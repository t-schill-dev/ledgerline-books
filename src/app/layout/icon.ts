import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  LucideArrowDown,
  LucideArrowLeft,
  LucideArrowLeftRight,
  LucideArrowUp,
  LucideArrowUpDown,
  LucideChartColumn,
  LucideCircleAlert,
  LucideCircleCheck,
  LucideClock,
  LucideCreditCard,
  LucideDynamicIcon,
  LucideEllipsis,
  LucideEye,
  LucideEyeOff,
  LucideFile,
  LucideFolder,
  LucideImport,
  LucideLayoutDashboard,
  LucideLock,
  LucideLogOut,
  LucidePencil,
  LucidePlus,
  LucideRepeat,
  LucideSearch,
  LucideSettings,
  LucideShare,
  LucideX,
  LucideSquareCheckBig,
  LucideStickyNote,
  type LucideIconData,
} from '@lucide/angular';

// Every icon in the app comes from the Lucide library (one style, one stroke width).
// Add a name here to make it available as <app-icon name="..." />.
const ICONS: Record<string, LucideIconData> = {
  dashboard: LucideLayoutDashboard.icon,
  review: LucideSquareCheckBig.icon,
  income: LucideArrowUp.icon,
  expenses: LucideArrowDown.icon,
  // Two arrows, one each way: money in, money out and transfers all live under Transactions.
  transactions: LucideArrowUpDown.icon,
  accounts: LucideCreditCard.icon,
  files: LucideFile.icon,
  folder: LucideFolder.icon,
  note: LucideStickyNote.icon,
  reports: LucideChartColumn.icon,
  'share-export': LucideShare.icon,
  'share-import': LucideImport.icon,
  plus: LucidePlus.icon,
  logout: LucideLogOut.icon,
  repeat: LucideRepeat.icon,
  alert: LucideCircleAlert.icon,
  clock: LucideClock.icon,
  check: LucideCircleCheck.icon,
  edit: LucidePencil.icon,
  transfer: LucideArrowLeftRight.icon,
  back: LucideArrowLeft.icon,
  more: LucideEllipsis.icon,
  eye: LucideEye.icon,
  'eye-off': LucideEyeOff.icon,
  search: LucideSearch.icon,
  lock: LucideLock.icon,
  settings: LucideSettings.icon,
  x: LucideX.icon,
  sort: LucideArrowUpDown.icon,
  'sort-asc': LucideArrowUp.icon,
  'sort-desc': LucideArrowDown.icon,
};

@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideDynamicIcon],
  template: `<svg [lucideIcon]="icon()" [size]="18" [strokeWidth]="2" aria-hidden="true"></svg>`,
  styles: ':host{display:inline-flex}svg{width:18px;height:18px}',
})
export class Icon {
  readonly name = input.required<string>();
  protected readonly icon = computed(() => ICONS[this.name()] ?? null);
}
