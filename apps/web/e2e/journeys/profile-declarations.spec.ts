import type { APIRequestContext } from "@playwright/test";
import { test, expect, json } from "../harness/fixtures.js";
import {
  baseline,
  createBaseline,
  createPosting,
  type Profile,
} from "./core-data.js";

async function extensionProfile(api: APIRequestContext) {
  const pairing = await api.get("/v1/extension/pairing-token", {
    headers: { "Sec-Fetch-Site": "same-origin" },
  });
  expect(pairing.status()).toBe(200);
  return api.get("/v1/extension/autofill/profile", {
    headers: {
      Authorization: `Bearer ${(await pairing.json()).token}`,
      Origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "Sec-Fetch-Site": "cross-site",
    },
  });
}

test("only explicit saved declarations reach screening and extension autofill", async ({
  api,
  app,
}) => {
  const { profile } = await createBaseline(api);
  const job = await createPosting(api, "declarations");
  const readDeclarations = async (version: number) => {
    const extension = await extensionProfile(api);
    expect(extension.status()).toBe(200);
    const autofill = (await extension.json()) as {
      profileVersion: number;
      fields: { path: string; value: string }[];
    };
    expect(autofill.profileVersion).toBe(version);
    const screening = await json<{
      sourceBinding: { profileVersion: number };
      facts: { id: string; text: string; sensitive: boolean }[];
    }>(api, "get", `/v1/jobs/${job.job_id}/screening-answers`);
    expect(screening.sourceBinding.profileVersion).toBe(version);
    return {
      fields: Object.fromEntries(
        autofill.fields
          .filter((f) => f.path.startsWith("application_"))
          .map((f) => [f.path, f.value]),
      ),
      facts: Object.fromEntries(
        screening.facts
          .filter((f) => f.id.startsWith("profile:/application_"))
          .map((f) => [f.id, [f.text, f.sensitive]]),
      ),
    };
  };

  expect(await readDeclarations(profile.profileVersion)).toEqual({
    fields: {},
    facts: {},
  });
  const document = {
    ...profile.profile,
    application_attestations: {
      age_18_plus: true,
      background_check_consent: false,
      felony_conviction: null,
      additional: { custom: "Explicit text", unanswered: null },
    },
    application_preferences: { how_heard: "Synthetic event" },
  };
  const accepted = await json<Profile>(api, "patch", "/v1/profile", {
    expectedProfileVersion: profile.profileVersion,
    profile: document,
  });
  const expected = {
    fields: {
      "application_attestations.age_18_plus": "true",
      "application_attestations.background_check_consent": "false",
      "application_preferences.how_heard": "Synthetic event",
    },
    facts: {
      "profile:/application_attestations/age_18_plus": ["true", true],
      "profile:/application_attestations/background_check_consent": [
        "false",
        true,
      ],
      "profile:/application_attestations/additional/custom": [
        '"Explicit text"',
        true,
      ],
      "profile:/application_preferences/how_heard": ['"Synthetic event"', true],
    },
  };
  expect(await readDeclarations(accepted.profileVersion)).toEqual(expected);
  const stale = await api.patch("/v1/profile", {
    data: {
      expectedProfileVersion: profile.profileVersion,
      profile: profile.profile,
    },
  });
  expect(stale.status()).toBe(409);
  for (const change of [
    { application_attestations: { background_check_consent: "false" } },
    { application_attestations: { age_18_plus: 1 } },
    { application_attestations: { felony_conviction: [] } },
    { application_attestations: { previously_worked_at_employer: 0 } },
    { application_attestations: { additional: { custom: {} } } },
    { application_preferences: { how_heard: true } },
  ]) {
    const invalid = await api.patch("/v1/profile", {
      data: {
        expectedProfileVersion: accepted.profileVersion,
        profile: { ...document, ...change },
      },
    });
    expect(invalid.status()).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: { code: "invalid_profile" },
    });
  }
  await app.restartApi();
  expect(await readDeclarations(accepted.profileVersion)).toEqual(expected);
  const cleared = await json<Profile>(api, "patch", "/v1/profile", {
    expectedProfileVersion: accepted.profileVersion,
    profile: profile.profile,
  });
  expect(await readDeclarations(cleared.profileVersion)).toEqual({
    fields: {},
    facts: {},
  });
});

test.describe("previously saved declarations", () => {
  test.use({ sourceRevision: "e23c0c3ca2d1c6d473a44b54c367ddc16343cbee" });

  test("invalid historical consent stays editable without authorizing applications", async ({
    api,
    app,
  }) => {
    const malformed = { background_check_consent: "false" };
    const { profile } = await createBaseline(api, {
      ...baseline,
      application_attestations: malformed,
    });
    const job = await createPosting(api, "historical-declaration");
    const path = `/v1/jobs/${job.job_id}/screening-answers`;
    const consent = "application_attestations.background_check_consent";
    const old = await extensionProfile(api);
    expect(old.status()).toBe(200);
    expect((await old.json()).fields).toContainEqual(
      expect.objectContaining({ path: consent, value: "false" }),
    );

    await app.upgradeSource();
    const blocked = await extensionProfile(api);
    expect(blocked.status()).toBe(409);
    expect(await blocked.json()).toMatchObject({
      error: { code: "application_declarations_invalid" },
    });
    expect(await json(api, "get", path)).toMatchObject({
      facts: [],
      sourceBinding: null,
      sourceFailure: "application_declarations_invalid",
    });
    const current = await json<Profile>(api, "get", "/v1/profile");
    expect(current).toMatchObject({
      profileVersion: profile.profileVersion,
      profile: { application_attestations: malformed },
    });
    const corrected = await json<Profile>(api, "patch", "/v1/profile", {
      expectedProfileVersion: current.profileVersion,
      profile: {
        ...current.profile,
        application_attestations: { background_check_consent: false },
      },
    });
    expect(corrected.profileVersion).toBe(current.profileVersion + 1);
    const recovered = await extensionProfile(api);
    expect(recovered.status()).toBe(200);
    expect((await recovered.json()).fields).toContainEqual(
      expect.objectContaining({ path: consent, value: "false" }),
    );
    expect(await json(api, "get", path)).toMatchObject({
      sourceFailure: null,
      sourceBinding: { profileVersion: corrected.profileVersion },
      facts: expect.arrayContaining([
        {
          id: "profile:/application_attestations/background_check_consent",
          sensitive: true,
          text: "false",
        },
      ]),
    });
  });
});
