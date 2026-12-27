import { ArrowDown, ArrowUp, Check, LayoutGrid, List } from "lucide-react";
import { SegmentedControl } from "@/components/SegmentedControl";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { OBJECT_FIELDS, changeObjectSort, type ObjectDisplay, type ObjectField } from "@/lib/objectSort";
import { cn } from "@/lib/utils";

export const FIELD_LABELS: Record<ObjectField, string> = {
  name: "名称", size: "大小", type: "类型", modified: "修改时间",
};

export function ObjectDisplayControls({
  display, onChange,
}: { display: ObjectDisplay; onChange: (next: ObjectDisplay) => void }) {
  const { t } = useI18n();
  const order = t(display.dir === "asc" ? "升序 ↑" : "降序 ↓");
  const label = t("排序：{field}", { field: t(FIELD_LABELS[display.field]) }) + " · " + order;
  const Arrow = display.dir === "asc" ? ArrowUp : ArrowDown;

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button" aria-label={label}
                className="btn-toolbar-secondary inline-flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium @[550px]/toolbar:px-2.5"
              >
                <Arrow className="size-3.5 text-muted-foreground" />
                <span className="hidden @[550px]/toolbar:inline">{t(FIELD_LABELS[display.field])}</span>
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent className="z-[60]">{label} · {t("仅对已加载项排序")}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-max min-w-52 whitespace-nowrap">
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
            {t("仅对已加载项排序")}
          </DropdownMenuLabel>
          {OBJECT_FIELDS.map(field => (
            <DropdownMenuItem
              key={field}
              onSelect={() => onChange(changeObjectSort(display, field))}
              className="justify-between"
            >
              <span className="inline-flex items-center gap-2">
                <Check className={cn("size-3.5", display.field !== field && "opacity-0")} />
                {t(FIELD_LABELS[field])}
              </span>
              {display.field === field ? <span className="text-xs text-muted-foreground">{order}</span> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <SegmentedControl
        value={display.layout}
        options={[
          { value: "grid", label: t("图标网格"), iconOnly: true, icon: <LayoutGrid className="size-3.5" /> },
          { value: "list", label: t("列表视图（表头排序）"), iconOnly: true, icon: <List className="size-3.5" /> },
        ]}
        onChange={layout => onChange({ ...display, layout })}
        ariaLabel={t("切换视图")}
      />
    </>
  );
}
