import type { ReactNode } from "react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/lib/i18n";

type QuickAction = { icon: LucideIcon; label: string; run: () => void };

export function FileListActions({
  name, tabStop, quick, children,
}: {
  name: string;
  tabStop: boolean;
  quick?: (QuickAction | undefined)[];
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      {quick?.map((action) => action && (
        <Button
          key={action.label}
          tabIndex={tabStop ? 0 : -1}
          type="button"
          variant="ghost"
          size="icon-xs"
          className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
          aria-label={action.label}
          onClick={action.run}
        >
          <action.icon />
        </Button>
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            tabIndex={tabStop ? 0 : -1}
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-foreground"
            aria-label={t("操作 {name}", { name })}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        {children}
      </DropdownMenu>
    </>
  );
}
