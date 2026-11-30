/**
 * A comment's text laid out on the grid (`ModuleDef.comment`): its lines and the tile they
 * need. The size has to be known without measuring the page (the ops place and push tiles
 * from it), so the text is set in a monospace font whose metrics are these numbers, and
 * the tile draws exactly the lines worked out here (`ModuleTile`, with these as its style).
 */

/** One grid cell, and the space between a tile and its cells: as `ui/canvas/geometry.ts` has them. */
export const COMMENT_CELL = 76;
export const COMMENT_INSET = 2;
/** The font: monospace, this many pixels, and the width of one of its characters. */
export const COMMENT_FONT = 13;
export const COMMENT_CHAR = 7.8;
/** One line of text, and the space round the text inside the tile. */
export const COMMENT_LINE = 19;
export const COMMENT_PAD_X = 8;
export const COMMENT_PAD_Y = 6;
/** The narrowest and widest a comment is, in cells; a longer line wraps at the widest. */
export const COMMENT_MIN_WIDTH = 2;
export const COMMENT_MAX_WIDTH = 5;
/** The most a comment holds. */
export const MAX_COMMENT = 500;

/** How many characters a line of a comment `width` cells wide holds. */
const columns = (width: number) => Math.floor((width * COMMENT_CELL - 2 * COMMENT_INSET - 2 * COMMENT_PAD_X) / COMMENT_CHAR);
/** How many lines a comment `height` cells tall holds. */
const rows = (height: number) => Math.floor((height * COMMENT_CELL - 2 * COMMENT_INSET - 2 * COMMENT_PAD_Y) / COMMENT_LINE);

/** A line broken at spaces into lines of at most `limit` characters; a word longer than that is cut. */
function wrap(line: string, limit: number): string[] {
  if (line.length <= limit) return [line];
  const out: string[] = [];
  let current: string | null = null;
  for (let word of line.split(" ")) {
    while (word.length > limit) {
      if (current !== null) out.push(current);
      current = null;
      out.push(word.slice(0, limit));
      word = word.slice(limit);
    }
    if (current === null) current = word;
    else if (current.length + 1 + word.length <= limit) current += " " + word;
    else {
      out.push(current);
      current = word;
    }
  }
  if (current !== null) out.push(current);
  return out;
}

export interface CommentLayout {
  /** The lines as drawn, wrapped. */
  lines: string[];
  /** The tile, in cells. */
  width: number;
  height: number;
}

/**
 * The lines and the tile of a comment: as wide as its longest line (as typed, between
 * `COMMENT_MIN_WIDTH` and `COMMENT_MAX_WIDTH` cells; longer lines wrap at the widest), and
 * as tall as its lines need.
 */
export function commentLayout(text: string): CommentLayout {
  const typed = text.slice(0, MAX_COMMENT).split("\n");
  const longest = Math.max(...typed.map((line) => line.length));
  let width = COMMENT_MIN_WIDTH;
  while (width < COMMENT_MAX_WIDTH && columns(width) < longest) width++;
  const lines = typed.flatMap((line) => wrap(line, columns(width)));
  let height = 1;
  while (rows(height) < lines.length) height++;
  return { lines, width, height };
}
