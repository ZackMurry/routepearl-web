package main

// A simple login page in front of the whole demo (web app and solver API).
//
// The user name and password are read from <dir>\login.txt, one line "user:password". After a correct login the
// browser gets a signed cookie, valid for loginDays; the signing key is kept in <dir>\session.key (created on the
// first start). Changing login.txt or deleting session.key logs everyone out. /logout logs out this browser.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	cookieName = "routepearl_session"
	loginDays  = 7
)

func withLogin(dir string, next http.Handler) (http.Handler, error) {
	line := readTrim(filepath.Join(dir, "login.txt"))
	if line == "" {
		return next, nil
	}
	user, pass, ok := strings.Cut(line, ":")
	if !ok || user == "" || pass == "" {
		return nil, fmt.Errorf("%s must be one line, user:password", filepath.Join(dir, "login.txt"))
	}
	key, err := sessionKey(filepath.Join(dir, "session.key"))
	if err != nil {
		return nil, err
	}
	l := &login{user: user, pass: pass, key: key, next: next}
	return l, nil
}

type login struct {
	user, pass string
	key        []byte
	next       http.Handler
}

func (l *login) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/login":
		l.loginPage(w, r)
		return
	case "/logout":
		http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/", MaxAge: -1, HttpOnly: true})
		http.Redirect(w, r, "/login", http.StatusSeeOther)
		return
	}
	if c, err := r.Cookie(cookieName); err == nil && l.valid(c.Value) {
		l.next.ServeHTTP(w, r)
		return
	}
	// Pages go to the login form; API calls and assets just get 401.
	if (r.Method == http.MethodGet || r.Method == http.MethodHead) && strings.Contains(r.Header.Get("Accept"), "text/html") {
		http.Redirect(w, r, "/login?next="+url.QueryEscape(r.URL.RequestURI()), http.StatusSeeOther)
		return
	}
	http.Error(w, "Log in first", http.StatusUnauthorized)
}

func (l *login) loginPage(w http.ResponseWriter, r *http.Request) {
	next := r.FormValue("next")
	if !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") || strings.HasPrefix(next, "/\\") {
		next = "/map" // only local paths, so the form can't send people elsewhere
	}
	data := struct{ Next, Error, User string }{Next: next}
	if r.Method == http.MethodPost {
		u, p := r.PostFormValue("username"), r.PostFormValue("password")
		userOK := subtle.ConstantTimeCompare([]byte(u), []byte(l.user)) == 1
		passOK := subtle.ConstantTimeCompare([]byte(p), []byte(l.pass)) == 1
		if userOK && passOK {
			exp := time.Now().Add(loginDays * 24 * time.Hour).Unix()
			http.SetCookie(w, &http.Cookie{
				Name: cookieName, Value: l.sign(exp), Path: "/", MaxAge: loginDays * 24 * 3600,
				HttpOnly: true, Secure: r.TLS != nil, SameSite: http.SameSiteLaxMode,
			})
			http.Redirect(w, r, next, http.StatusSeeOther)
			return
		}
		time.Sleep(time.Second) // slows down guessing
		data.Error, data.User = "Wrong user name or password.", u
		w.WriteHeader(http.StatusUnauthorized)
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = loginTmpl.Execute(w, data)
}

// A session cookie is "<expiry unix>.<hmac>". The HMAC also covers the credentials, so changing them ends old sessions.
func (l *login) sign(exp int64) string {
	m := hmac.New(sha256.New, l.key)
	fmt.Fprintf(m, "%d\x00%s\x00%s", exp, l.user, l.pass)
	return strconv.FormatInt(exp, 10) + "." + hex.EncodeToString(m.Sum(nil))
}

func (l *login) valid(v string) bool {
	expS, _, ok := strings.Cut(v, ".")
	if !ok {
		return false
	}
	exp, err := strconv.ParseInt(expS, 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return false
	}
	return hmac.Equal([]byte(v), []byte(l.sign(exp)))
}

func sessionKey(path string) ([]byte, error) {
	if b, err := os.ReadFile(path); err == nil && len(b) >= 32 {
		return b, nil
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	return b, os.WriteFile(path, b, 0o600)
}

var loginTmpl = template.Must(template.New("login").Parse(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RoutePearl · Log in</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f1f5f9;
         font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #0f172a; }
  form { background: #fff; padding: 32px; border-radius: 12px; width: 300px;
         box-shadow: 0 4px 24px rgba(15, 23, 42, .08); }
  h1 { margin: 0 0 4px; font-size: 22px; }
  p.sub { margin: 0 0 24px; color: #64748b; font-size: 14px; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; }
  input { width: 100%; box-sizing: border-box; padding: 9px 11px; font-size: 15px;
          border: 1px solid #cbd5e1; border-radius: 8px; }
  input:focus { outline: 2px solid #2563eb; border-color: transparent; }
  button { margin-top: 22px; width: 100%; padding: 10px; font-size: 15px; font-weight: 600; color: #fff;
           background: #2563eb; border: 0; border-radius: 8px; cursor: pointer; }
  button:hover { background: #1d4ed8; }
  .err { margin-top: 14px; color: #b91c1c; font-size: 14px; }
</style></head>
<body>
<form method="post" action="/login">
  <h1>RoutePearl</h1>
  <p class="sub">Log in to open the mission planner.</p>
  <input type="hidden" name="next" value="{{.Next}}">
  <label for="u">User name</label>
  <input id="u" name="username" autocomplete="username" value="{{.User}}" required autofocus>
  <label for="p">Password</label>
  <input id="p" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Log in</button>
  {{if .Error}}<div class="err">{{.Error}}</div>{{end}}
</form>
</body></html>`))
