import { IconHelpCircle } from "@tabler/icons-react";

import { Button } from "./button.js";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.js";

export interface ContextHelpProps {
  readonly label: string;
  readonly description: string;
  readonly openOnHover?: boolean;
  readonly documentation?: { readonly href: string; readonly label: string };
}

/** A short, keyboard-accessible explanation beside a displayed value or section. */
export function ContextHelp({ label, description, openOnHover = false, documentation }: ContextHelpProps) {
  const name = `Help for ${label}`;
  return (
    <Popover modal={!openOnHover}>
      <PopoverTrigger
        openOnHover={openOnHover}
        delay={160}
        closeDelay={180}
        render={
          <Button
            aria-label={name}
            className="context-help-trigger"
            size="content"
            title={name}
            type="button"
            variant="ghost"
          />
        }
      >
        <IconHelpCircle aria-hidden="true" size={15} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={`${label} explanation`}
        className="w-80 max-w-[calc(100vw-2rem)]"
        role="dialog"
        side="bottom"
        sideOffset={6}
      >
        <div className="grid gap-2">
          <p data-typography="component-title">{label}</p>
          <p data-typography="body">{description}</p>
          {documentation ? <a className="underline underline-offset-4" href={documentation.href} target="_blank" rel="noreferrer">
            {documentation.label}
          </a> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
