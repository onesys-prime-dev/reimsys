import type { NextFunction, Request, Response } from 'express';
import { cleanDeep, tooDeep } from '@reimsys/shared';
import { badRequest } from '../lib/errors.js';

/** Passwords are the one kind of text where every character counts, so they are left exactly as typed. */
const KEEP = ['password', 'currentPassword', 'newPassword', 'pass', 'token'];

/**
 * Every text that arrives in a JSON request is cleaned of blank-looking characters at both ends (zero-width spaces, the Hangul filler, the Braille
 * blank and the like) before any rule looks at it, so "required" and "at least N characters" are judged on what a person can see.
 */
export function cleanBodyText(req: Request, _res: Response, next: NextFunction) {
  // Nothing the app sends is anywhere near this deep; refuse it before anything walks through it.
  if (tooDeep(req.body, 32)) return next(badRequest('The request could not be read.', 'BAD_REQUEST'));
  if (req.body && typeof req.body === 'object') req.body = cleanDeep(req.body, KEEP);
  next();
}
