// Moves are the player's own: a line of 10 moves is 10 of theirs and 10 replies.
export const MAX_TRUNK_MOVES = 20;
export const DEFAULT_TRUNK_MOVES = 10;
export const DEFAULT_REPLY_COVERAGE = 0.6;

// How long a branch runs where the trunk still has `left` moves to go. `ratio` is
// how often its first move is played, against the most played one.
export const branchMoves = (left, ratio) => Math.round(Math.max(0, left - 1) * ratio);
