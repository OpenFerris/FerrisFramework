/**
 * The Desk's import path for the Solid UI menu.
 *
 * `dropdown.tsx` predates the Solid UI migration; the generated component is
 * `dropdown-menu.tsx`. Re-exporting here keeps the shell's imports stable while
 * every behaviour (keyboard, submenus, collision handling) is Solid UI's.
 */
export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuShortcut,
} from "./dropdown-menu";
