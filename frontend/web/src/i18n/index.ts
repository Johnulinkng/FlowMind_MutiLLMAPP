import en from "./messages/en";
import zhCN from "./messages/zh-CN";
import { DEFAULT_LOCALE, type Locale } from "./locales";

export const messages = {
  "zh-CN": zhCN,
  en,
} as const;

export type Messages = (typeof messages)[typeof DEFAULT_LOCALE];

export function getMessages(locale: Locale) {
  return messages[locale] ?? messages[DEFAULT_LOCALE];
}
