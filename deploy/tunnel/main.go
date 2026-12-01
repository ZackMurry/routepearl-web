// routepearl-tunnel puts the RoutePearl demo on the internet through Tailscale Funnel, as its own Tailscale
// device. It does not use (or need) a Tailscale app installed on the machine: it joins the tailnet that the
// auth key belongs to, under its own name, with its own keys and Funnel setting.
//
//	https://<hostname>.<tailnet>.ts.net/            -> the web app   (127.0.0.1:3000)
//	https://<hostname>.<tailnet>.ts.net/backend/... -> the solver    (127.0.0.1:8000, "/backend" removed)
//
// Usage:
//
//	routepearl-tunnel -dir C:\RoutePearl\tunnel
//
// It reads the auth key from <dir>\authkey.txt (only needed for the first start; afterwards the device's
// identity is kept in <dir>\state). If <dir>\password.txt exists, visitors must enter that password
// (any user name) before seeing anything.
package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"time"

	"tailscale.com/tsnet"
)

func main() {
	dir := flag.String("dir", `C:\RoutePearl\tunnel`, "folder holding authkey.txt, password.txt and the device state")
	hostname := flag.String("hostname", "routepearl", "Tailscale device name (first part of the address)")
	web := flag.String("web", "http://127.0.0.1:3000", "the web app")
	solver := flag.String("solver", "http://127.0.0.1:8000", "the solver API")
	local := flag.String("local", "", "also serve plain HTTP on this local address (e.g. 127.0.0.1:8080) for testing")
	noFunnel := flag.Bool("no-funnel", false, "don't join Tailscale; only serve -local (testing)")
	flag.Parse()

	if err := os.MkdirAll(*dir, 0o700); err != nil {
		log.Fatal(err)
	}
	handler := withPassword(readTrim(filepath.Join(*dir, "password.txt")), router(mustURL(*web), mustURL(*solver)))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	if *local != "" {
		go func() {
			log.Printf("local test address: http://%s", *local)
			log.Fatal(http.ListenAndServe(*local, handler))
		}()
	}
	if *noFunnel {
		<-ctx.Done()
		return
	}

	stateDir := filepath.Join(*dir, "state")
	authKey := readTrim(filepath.Join(*dir, "authkey.txt"))
	if entries, _ := os.ReadDir(stateDir); authKey == "" && len(entries) == 0 {
		log.Fatalf("not set up: put a Tailscale auth key in %s", filepath.Join(*dir, "authkey.txt"))
	}
	srv := &tsnet.Server{
		Hostname: *hostname,
		Dir:      stateDir,
		AuthKey:  authKey,
		Logf:     func(string, ...any) {}, // tsnet's own logs are very chatty
	}
	defer srv.Close()

	// Wait until the device is up, then report its public address.
	upCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	st, err := srv.Up(upCtx)
	cancel()
	if err != nil {
		log.Fatalf("could not join Tailscale (is authkey.txt valid?): %v", err)
	}
	name := strings.TrimSuffix(st.Self.DNSName, ".")

	ln, err := srv.ListenFunnel("tcp", ":443")
	if err != nil {
		log.Fatalf("Funnel refused (allow Funnel for this device in the Tailscale admin console, and turn on HTTPS): %v", err)
	}
	log.Printf("public address: https://%s", name)
	_ = os.WriteFile(filepath.Join(*dir, "address.txt"), []byte("https://"+name+"\n"), 0o644)

	hs := &http.Server{Handler: handler, ReadHeaderTimeout: 30 * time.Second}
	go func() { <-ctx.Done(); hs.Close() }()
	if err := hs.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
		log.Fatal(err)
	}
}

// router sends /backend/... to the solver (without the prefix) and everything else to the web app.
func router(web, solver *url.URL) http.Handler {
	webProxy := httputil.NewSingleHostReverseProxy(web)
	solverProxy := httputil.NewSingleHostReverseProxy(solver)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend" || strings.HasPrefix(r.URL.Path, "/backend/") {
			r.URL.Path = strings.TrimPrefix(r.URL.Path, "/backend")
			if r.URL.Path == "" {
				r.URL.Path = "/"
			}
			r.URL.RawPath = ""
			solverProxy.ServeHTTP(w, r)
			return
		}
		webProxy.ServeHTTP(w, r)
	})
}

// withPassword asks for a password (any user name) when one is set.
func withPassword(password string, next http.Handler) http.Handler {
	if password == "" {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, p, ok := r.BasicAuth()
		if !ok || subtle.ConstantTimeCompare([]byte(p), []byte(password)) != 1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="RoutePearl demo", charset="UTF-8"`)
			http.Error(w, "Password required", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func readTrim(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func mustURL(s string) *url.URL {
	u, err := url.Parse(s)
	if err != nil {
		log.Fatal(err)
	}
	return u
}
