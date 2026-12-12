// Single place for the app's working name and tunable constants.
export const APP_NAME = 'ChessBloom';

/**
 * Raw URL of curated-authors.json, fetched only when the user asks for an updated list (Settings). It points at a git
 * tag, not at main: the tag is moved when the list is updated (see README, "Curated authors").
 */
export const CURATED_AUTHORS_URL = 'https://raw.githubusercontent.com/travisdk/ChessBloom/authors-v3/src/data/curated-authors.json';

export const LICHESS_BASE = 'https://lichess.org';
export const LICHESS_EXPLORER = 'https://explorer.lichess.ovh';

/** Automatic grading thresholds (milliseconds from position shown to correct move). */
export const GRADE_EASY_MAX_MS = 2500;
export const GRADE_HARD_MIN_MS = 12000;

/** A card that was failed this many times is a "problem child". */
export const PROBLEM_FAIL_COUNT = 3;

/** A question missed in Drill comes back after this many other questions (or at the end of the session if fewer are left). */
export const RELEARN_GAP = 3;
/** A question is asked at most this many times in one session. After the last miss the right move is shown and it is let go. */
export const RELEARN_MAX_MISSES = 3;

export const DEFAULT_NEW_PER_DAY = 10;
export const DEFAULT_RETENTION = 0.9;

/** Indexer politeness. Lichess asks for one request at a time. */
export const INDEXER_DELAY_MS = 2500;
export const INDEXER_RATE_LIMIT_WAIT_MS = 65_000;
export const INDEXER_MAX_STUDIES_PER_AUTHOR = 150;
export const INDEXER_MAX_CHAPTERS_PER_STUDY = 200;

/** A study that failed to index is tried again on later runs, at most this many times in total. */
export const INDEXER_MAX_STUDY_ATTEMPTS = 3;
/** How many times in a row one run waits out a rate limit before giving up until the next start. */
export const INDEXER_MAX_RATE_LIMIT_ROUNDS = 5;
