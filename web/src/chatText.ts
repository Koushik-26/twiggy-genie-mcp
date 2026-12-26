export function hideDishIds(text: string): string {
  return text
    // "(ID: dish)", "*(ID: D0757)*", "(Dish ID: D0757)"
    .replace(/[ \t]*[*_`]*\(\s*(?:dish[ _]?)?id\s*:(?!\s*`?ord_)[^)\n]*\)[*_`]*/gi, "")
    // "— *Dish ID: D2102*"
    .replace(/[ \t]*[—–|-]?[ \t]*[*_`]*dish[ _]?id\s*:\s*[*_`]*D\d{4}[*_`]*/gi, "")
    // any bare dish ID left over
    .replace(/[ \t]*`?\bD\d{4}\b`?/g, "");
}