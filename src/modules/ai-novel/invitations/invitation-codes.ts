import { randomInt } from "node:crypto";

const letters = "ABCDEFGHJKMNPQRSTUVWXYZ";
const alphabet = "23456789" + letters;
const codeLength = 6;
const attemptsPerFormat = 12;

export function* promotionCodes() {
  for (let attempt = 0; attempt < attemptsPerFormat; attempt++) {
    const letterIndex = randomInt(codeLength);
    yield Array.from({ length: codeLength }, (_, index) => {
      const chars = index === letterIndex ? letters : alphabet;
      return chars[randomInt(chars.length)];
    }).join("");
  }
}

export function* friendCodes() {
  for (let attempt = 0; attempt < attemptsPerFormat; attempt++) {
    yield String(randomInt(10 ** codeLength)).padStart(codeLength, "0");
  }
  yield* promotionCodes();
}
