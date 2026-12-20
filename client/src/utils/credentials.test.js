import test from "node:test";
import assert from "node:assert/strict";
import { parseDeliveredCredentials } from "./credentials.js";

test("parses bare email:password format", () => {
  const res = parseDeliveredCredentials({ voucherCode: "user@example.com:Pass1234!" });
  assert.ok(res);
  assert.equal(res.emailLabel, "EMAIL");
  assert.equal(res.email, "user@example.com");
  assert.equal(res.password, "Pass1234!");
  assert.equal(res.profile, null);
  assert.equal(res.pin, null);
  assert.equal(res.twoFactor, null);
});

test("parses pipe-delimited credentials with profile and PIN", () => {
  const res = parseDeliveredCredentials({
    voucherCode: "netflix.slot@mail.com | Secret#99 | Profile: Slot 2 | PIN 4821"
  });
  assert.ok(res);
  assert.equal(res.email, "netflix.slot@mail.com");
  assert.equal(res.password, "Secret#99");
  assert.equal(res.profile, "Slot 2");
  assert.equal(res.pin, "4821");
});

test("parses multi-line labeled credentials with profile, PIN, 2FA, and note", () => {
  const res = parseDeliveredCredentials({
    voucherCode:
      "Email: buyer@birr.et\nPassword: MyPassword2026\nProfile: Kids\nPIN: 1122\n2FA: JBSWY3DPEHPK3PXP\nNote: Do not change password"
  });
  assert.ok(res);
  assert.equal(res.email, "buyer@birr.et");
  assert.equal(res.password, "MyPassword2026");
  assert.equal(res.profile, "Kids");
  assert.equal(res.pin, "1122");
  assert.equal(res.twoFactor, "JBSWY3DPEHPK3PXP");
  assert.match(res.note, /Do not change password/);
  assert.match(res.copyAllText, /Email: buyer@birr\.et/);
  assert.match(res.copyAllText, /Password: MyPassword2026/);
});

test("parses inline labeled Login + Password + PIN", () => {
  const res = parseDeliveredCredentials({
    voucherCode: "Login: pro_user99 Password: StrongPass! PIN: 9090"
  });
  assert.ok(res);
  assert.equal(res.emailLabel, "LOGIN");
  assert.equal(res.email, "pro_user99");
  assert.equal(res.password, "StrongPass!");
  assert.equal(res.pin, "9090");
});

test("parses structured credentials object", () => {
  const res = parseDeliveredCredentials({
    credentials: {
      email: "gpt@plus.ai",
      password: "OpenAI#1",
      twoFactor: "998877"
    }
  });
  assert.ok(res);
  assert.equal(res.email, "gpt@plus.ai");
  assert.equal(res.password, "OpenAI#1");
  assert.equal(res.twoFactor, "998877");
});

test("returns null for Gemini CDK, single voucher codes, URLs, and direct UID top-ups", () => {
  assert.equal(parseDeliveredCredentials({ voucherCode: "G3M-ABCD-EFGH-1234" }), null);
  assert.equal(parseDeliveredCredentials({ voucherCode: "sk-live-fableai-9988776655" }), null);
  assert.equal(
    parseDeliveredCredentials({ voucherCode: "https://www.fableaiapi.com/redeem?code=123" }),
    null
  );
  assert.equal(parseDeliveredCredentials({ voucherCode: "KEY:ABCD-1234-EFGH" }), null);
  assert.equal(
    parseDeliveredCredentials({
      deliveryType: "UID Top-Up",
      targetAccount: "5123456789",
      voucherCode: null
    }),
    null
  );
});
