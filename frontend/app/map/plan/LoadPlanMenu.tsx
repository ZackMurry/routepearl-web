'use client'

/**
 * "Load Plan" menu: open a saved plan (.json) or a spreadsheet (.xlsx / .csv),
 * load one of the example cities, or download the blank template.
 */
import React from 'react'
import { Button, DropdownMenu } from '@radix-ui/themes'
import { Download, FileSpreadsheet, FolderOpen, MapPinned } from 'lucide-react'

export interface PlanExample {
  file: string // under /examples/
  title: string
  fleet: string
}

// Spreadsheets in public/examples (made by scripts/make_plan_examples.py).
export const PLAN_EXAMPLES: PlanExample[] = [
  { file: 'KansasCity_truck_only.xlsx', title: 'Kansas City, MO', fleet: '1 truck, no drones' },
  { file: 'StLouis_1truck_1drone.xlsx', title: 'St. Louis, MO', fleet: '1 truck + 1 drone' },
  { file: 'Austin_1truck_3drones.xlsx', title: 'Austin, TX', fleet: '1 truck + 3 drones' },
  { file: 'Chicago_3trucks_drones.xlsx', title: 'Chicago, IL', fleet: '3 trucks, 2 drones each' },
]
export const PLAN_TEMPLATE = 'RoutePearl_plan_template.xlsx'

interface Props {
  disabled?: boolean
  style?: React.CSSProperties
  onOpenFile: () => void
  onLoadExample: (example: PlanExample) => void
}

export function LoadPlanMenu({ disabled, style, onOpenFile, onLoadExample }: Props) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger disabled={disabled}>
        <Button size='2' variant='soft' style={style} disabled={disabled} data-testid='load-plan'>
          <FolderOpen size={14} /> Load Plan
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content style={{ zIndex: 3000 }}>
        <DropdownMenu.Item onSelect={onOpenFile}>
          <FolderOpen size={14} /> Open file… (.json, .xlsx, .csv)
        </DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Label>Example plans</DropdownMenu.Label>
        {PLAN_EXAMPLES.map(ex => (
          <DropdownMenu.Item key={ex.file} onSelect={() => onLoadExample(ex)}>
            <MapPinned size={14} /> {ex.title} — {ex.fleet}
          </DropdownMenu.Item>
        ))}
        <DropdownMenu.Separator />
        <DropdownMenu.Item asChild>
          <a href={`/examples/${PLAN_TEMPLATE}`} download>
            <FileSpreadsheet size={14} /> Download blank template (.xlsx)
          </a>
        </DropdownMenu.Item>
        <DropdownMenu.Sub>
          <DropdownMenu.SubTrigger>
            <Download size={14} /> Download an example (.xlsx)
          </DropdownMenu.SubTrigger>
          <DropdownMenu.SubContent style={{ zIndex: 3001 }}>
            {PLAN_EXAMPLES.map(ex => (
              <DropdownMenu.Item key={ex.file} asChild>
                <a href={`/examples/${ex.file}`} download>
                  {ex.title} — {ex.fleet}
                </a>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.SubContent>
        </DropdownMenu.Sub>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
}
