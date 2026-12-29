import { TextInput } from "@astryxdesign/core/TextInput";
import type { ComponentProps } from "react";
import { UiIcon } from "../sdk/icons.js";

/** One visible search control. The consumer owns filtering, navigation and focus return. */
export function OverlaySearch(props: ComponentProps<typeof TextInput>) {
  return (
    <TextInput
      isLabelHidden
      hasClear
      startIcon={<UiIcon name="search" width={18} height={18} />}
      controlClassName="touch-control"
      autoComplete="off"
      {...props}
    />
  );
}
