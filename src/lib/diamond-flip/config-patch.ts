/** Send only deliberate edits; revision checking remains mandatory in PostgreSQL. */
export function changedConfigFields(saved:Record<string,unknown>,draft:Record<string,unknown>):Record<string,unknown> {
  return Object.fromEntries(Object.entries(draft).filter(([key,value])=>key!=='revision'&&value!==saved[key]));
}
