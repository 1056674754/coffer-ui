import { keyToLabel } from "pptx-react-viewer/i18n";
import { translationsZh } from "./ppt/pptxViewerI18nZh";

/** 完整简体中文词包（直接沿用 Eduhub/Portal 的 pptxViewerI18nZh）。 */
export const slidesTranslationsZh: Record<string, string> = { ...translationsZh };

/** 给内核模板/Menu 的 translate 回调：优先中文词包，缺键回退可读标签。 */
export function translateViewerKey(key: string): string {
  return slidesTranslationsZh[key] ?? keyToLabel(key);
}
