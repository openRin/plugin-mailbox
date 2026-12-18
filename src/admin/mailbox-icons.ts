import {
  Bell,
  Bot,
  Briefcase,
  Code2,
  Globe,
  Headset,
  Heart,
  Inbox,
  Plane,
  Shield,
  ShoppingBag,
  Star,
  User,
  CreditCard,
} from "lucide-vue-next";
import type { Component } from "vue";
import type { MailboxColorId, MailboxIconId } from "../server/types.ts";

export const MAILBOX_LUCIDE_ICONS: Record<
  Exclude<MailboxIconId, "" | "letter">,
  Component
> = {
  user: User,
  headset: Headset,
  briefcase: Briefcase,
  plane: Plane,
  shield: Shield,
  bell: Bell,
  code: Code2,
  globe: Globe,
  "credit-card": CreditCard,
  "shopping-bag": ShoppingBag,
  heart: Heart,
  star: Star,
  bot: Bot,
  inbox: Inbox,
};

export const MAILBOX_COLOR_OPTIONS: ReadonlyArray<{
  id: Exclude<MailboxColorId, "">;
  swatch: string;
}> = [
  { id: "neutral", swatch: "#71717a" },
  { id: "blue", swatch: "#2563eb" },
  { id: "emerald", swatch: "#16a34a" },
  { id: "amber", swatch: "#d97706" },
  { id: "rose", swatch: "#e11d48" },
  { id: "violet", swatch: "#7c3aed" },
  { id: "cyan", swatch: "#0891b2" },
];

export function resolveMailboxIcon(icon: MailboxIconId | string | undefined): Component | null {
  if (!icon || icon === "letter") return null;
  return (MAILBOX_LUCIDE_ICONS as Record<string, Component>)[icon] ?? null;
}

export function getMailboxInitial(address: string, label?: string): string {
  const source = (label || address.split("@")[0] || "M").trim();
  const match = source.match(/[a-zA-Z0-9\u4e00-\u9fa5]/);
  return (match?.[0] ?? source.charAt(0) ?? "M").toUpperCase();
}
