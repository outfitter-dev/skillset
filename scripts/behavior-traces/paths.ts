/** A file or directory name of letters, digits and common marks, with single spaces only inside it. */
const NAME = /^[\p{L}\p{N}_@+()[\].-]+(?: [\p{L}\p{N}_@+()[\].-]+)*$/u;
const DOTS = /^\.+$/u;

/**
 * Whether a recorded path stays inside the directory it is read from. Only a
 * plain relative path does: names joined by single slashes, with no `.` or
 * `..`. An absolute path, a drive letter, a URL, a backslash, a variable or an
 * escape is never one, so nothing has to be resolved to judge it.
 */
export function isInside(file: string): boolean {
  return file.split("/").every((name) => NAME.test(name) && !DOTS.test(name));
}
