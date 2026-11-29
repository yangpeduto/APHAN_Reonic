/**
 * The component a checklist label asks for, for short hints:
 * "Foto vom Hausanschlusskasten (HAK)" -> "Hausanschlusskasten",
 * "Fotos des geplanten Außen-Aufstellorts" -> "Außen-Aufstellort".
 */
export function componentNameFromLabel(label: string): string {
  let name = label
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .trim();
  const prefix = name.match(
    /^(?:fotos?|bilder?|aufnahmen?|photos?)\s+(vom|von|der|des|dem|zum|zur|einer|eines|einem|of(?: the)?)\s+/i,
  );
  if (prefix) {
    name = name.slice(prefix[0].length);
    name = name.replace(/^(?:bestehenden|geplanten|aktuellen|vorhandenen)\s+/i, '');
    if (prefix[1].toLowerCase() === 'des')
      name = name.replace(/(ort|kessel|schranks?|dach)s$/i, '$1');
  }
  name = name.trim();
  if (!name) return label.replace(/\s+/g, ' ').trim();
  return name[0].toUpperCase() + name.slice(1);
}
