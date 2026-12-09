/** `value` itself when it is an Error, otherwise an Error with its text */
export function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}
