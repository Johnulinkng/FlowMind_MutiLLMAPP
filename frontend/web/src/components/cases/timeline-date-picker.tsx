"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

import styles from "./timeline-date-picker.module.css";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
};

function parseDate(value: string): Date | null {
  const parts = value.slice(0, 10).split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

function toDateValue(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function dateLabel(value: string): string {
  const date = parseDate(value);
  return date
    ? date.getFullYear() + " / " + String(date.getMonth() + 1).padStart(2, "0") + " / " + String(date.getDate()).padStart(2, "0")
    : "选择日期";
}

export function TimelineDatePicker({ label, value, onChange }: Props) {
  const selected = parseDate(value);
  const [open, setOpen] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => selected ?? new Date());
  const [position, setPosition] = useState({ top: 0, left: 0, above: false });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selected) setVisibleMonth(selected);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const placePopover = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 284;
      const height = 330;
      const above = window.innerHeight - rect.bottom < height + 12 && rect.top > height + 12;
      setPosition({
        top: above ? rect.top - 8 : rect.bottom + 8,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        above,
      });
    };
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    placePopover();
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", placePopover);
    window.addEventListener("scroll", placePopover, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", placePopover);
      window.removeEventListener("scroll", placePopover, true);
    };
  }, [open]);

  const calendarDays = useMemo(() => {
    const year = visibleMonth.getFullYear();
    const month = visibleMonth.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const totalDays = new Date(year, month + 1, 0).getDate();
    return [
      ...Array.from({ length: firstWeekday }, () => null),
      ...Array.from({ length: totalDays }, (_, index) => new Date(year, month, index + 1)),
    ];
  }, [visibleMonth]);

  const choose = (date: Date) => {
    onChange(toDateValue(date));
    setOpen(false);
  };
  const shiftMonth = (offset: number) => setVisibleMonth(current => new Date(current.getFullYear(), current.getMonth() + offset, 1));
  const todayValue = toDateValue(new Date());

  const popover = open ? (
    <div
      ref={popoverRef}
      className={styles.popover}
      style={{ top: position.top, left: position.left, transform: position.above ? "translateY(-100%)" : undefined }}
      role="dialog"
      aria-label={label + "日期选择器"}
    >
      <div className={styles.monthHeader}>
        <strong>{visibleMonth.getFullYear()}年 {visibleMonth.getMonth() + 1}月</strong>
        <div>
          <button type="button" onClick={() => shiftMonth(-1)} aria-label="上个月"><ChevronLeft size={15} /></button>
          <button type="button" onClick={() => shiftMonth(1)} aria-label="下个月"><ChevronRight size={15} /></button>
        </div>
      </div>
      <div className={styles.weekdays} aria-hidden="true">
        {["日", "一", "二", "三", "四", "五", "六"].map(day => <span key={day}>{day}</span>)}
      </div>
      <div className={styles.days}>
        {calendarDays.map((date, index) => date ? (
          <button
            type="button"
            key={toDateValue(date)}
            className={styles.day + (toDateValue(date) === value ? " " + styles.selected : "") + (toDateValue(date) === todayValue ? " " + styles.today : "")}
            onClick={() => choose(date)}
            aria-pressed={toDateValue(date) === value}
          >{date.getDate()}</button>
        ) : <span key={"empty-" + index} />)}
      </div>
      <div className={styles.footer}>
        <button type="button" onClick={() => { onChange(""); setOpen(false); }} disabled={!value}>清除</button>
        <button type="button" onClick={() => choose(new Date())}>今天</button>
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger + (open ? " " + styles.open : "")}
        onClick={() => setOpen(current => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label + "日期：" + dateLabel(value)}
      >
        <CalendarDays size={15} aria-hidden="true" />
        <span className={value ? undefined : styles.placeholder}>{dateLabel(value)}</span>
        <ChevronDown size={14} className={styles.chevron} aria-hidden="true" />
      </button>
      {typeof document !== "undefined" && popover ? createPortal(popover, document.body) : null}
    </>
  );
}
