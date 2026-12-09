import * as z from 'zod/mini';

const characters = (count: number): string =>
  `${count} ${count === 1 ? 'character' : 'characters'}`;

/**
 * The one wording for a text that is over or under its limit, so every form says it the same
 * way: "Your post is too long (maximum 500 characters)". `what` names the thing as its writer
 * would ("Your password", "This option").
 */
export const tooLong = (max: number, what = 'This'): string =>
  `${what} is too long (maximum ${characters(max)})`;
export const tooShort = (min: number, what = 'This'): string =>
  `${what} is too short (minimum ${characters(min)})`;

/**
 * The safety net under the messages the schemas spell out: a length limit declared without one
 * would answer in zod's developer wording ("Too big: expected string to have <=128 characters"),
 * and that sentence ends up under a form field. Every other kind of issue is left to the wording
 * that is installed: zod's English in the API, which is what a log and an API client want to
 * read, and none in the browser, where `zod/mini` answers "Invalid input" (ADR 0030).
 */
z.config({
  customError: (issue) => {
    if (issue.origin !== 'string') return undefined;
    if (issue.code === 'too_big') return tooLong(Number(issue.maximum));
    if (issue.code === 'too_small') return tooShort(Number(issue.minimum));
    return undefined;
  },
});
