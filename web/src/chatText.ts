export function hideDishIds(text: string): string {
  return text.replace(/\bD\d{4}\b/g, "dish");
}
