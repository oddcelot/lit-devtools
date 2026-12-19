/**
 * A type's text on one line: line breaks and the indents around them become
 * single spaces, and a union's leading `|` goes, so a type written over
 * several lines reads in a table cell as TypeScript prints it.
 */
export const typeLine = (text: string): string =>
  text.replace(/\s*\n\s*/g, ' ').replace(/^\|\s*/, '');
