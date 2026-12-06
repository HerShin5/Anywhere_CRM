export const E164_PHONE_PATTERN = /^\+[1-9]\d{7,14}$/u;
export function isE164PhoneNumber(value) {
    return E164_PHONE_PATTERN.test(value);
}
//# sourceMappingURL=types.js.map