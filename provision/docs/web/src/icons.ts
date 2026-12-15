import bookmarkFill from "@phosphor-icons/core/assets/fill/bookmark-simple-fill.svg?raw";
import arrowLeft from "@phosphor-icons/core/assets/regular/arrow-left.svg?raw";
import bookmark from "@phosphor-icons/core/assets/regular/bookmark-simple.svg?raw";
import chatText from "@phosphor-icons/core/assets/regular/chat-text.svg?raw";
import check from "@phosphor-icons/core/assets/regular/check.svg?raw";
import copy from "@phosphor-icons/core/assets/regular/copy.svg?raw";
import eye from "@phosphor-icons/core/assets/regular/eye.svg?raw";
import eyeSlash from "@phosphor-icons/core/assets/regular/eye-slash.svg?raw";
import fileText from "@phosphor-icons/core/assets/regular/file-text.svg?raw";
import linkSimple from "@phosphor-icons/core/assets/regular/link-simple.svg?raw";
import lock from "@phosphor-icons/core/assets/regular/lock-simple.svg?raw";
import plus from "@phosphor-icons/core/assets/regular/plus.svg?raw";
import trash from "@phosphor-icons/core/assets/regular/trash.svg?raw";
import upload from "@phosphor-icons/core/assets/regular/upload-simple.svg?raw";
import x from "@phosphor-icons/core/assets/regular/x.svg?raw";

export const ICONS = {
  arrowLeft,
  bookmark,
  bookmarkFill,
  chatText,
  check,
  copy,
  eye,
  eyeSlash,
  fileText,
  linkSimple,
  lock,
  plus,
  trash,
  upload,
  x,
} as const;

export type IconName = keyof typeof ICONS;

export function iconEl(name: IconName, className = "ico"): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = ICONS[name];
  return span;
}
