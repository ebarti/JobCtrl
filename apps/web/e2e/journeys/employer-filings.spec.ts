import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect, json } from "../harness/fixtures.js";

test("historical filings require exact local review and preserve the last accepted snapshot", async ({ api, app }) => {
  // Both sources share this workspace. Each review, acceptance and readback starts a fresh CLI process.
  test.setTimeout(180_000);
  const post = (key: string, title: string) => json<{ job_id: string }>(api, "post", "/v1/jobs/capture", {
    url: `https://example.com/${key}`,
    title,
    company: "Synthetic Public Brand",
    description: "Maintain publication evidence.",
  });
  const primary = await post("filing-history-a", "Synthetic Records Engineer");
  const other = await post("filing-history-b", "Synthetic Filing Analyst");
  expect(other.job_id).not.toBe(primary.job_id);
  const jobId = primary.job_id;
  const show = (id: string) => app.cli(["employer-filings", "show", id]);
  const confirmCompany = async (id: string) => {
    const result = await app.cli([
      "company-briefing", "configure", id, "--company-url", "https://filing-company.example/",
      "--source", "https://filing-company.example/about", "--confirm-identity", "--json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  const error = async (args: string[], code: string) => {
    const result = await app.cli(args);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr).error.code).toBe(code);
  };
  const output = async (args: string[]) => {
    const result = await app.cli(args);
    expect(result.exitCode, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  await error(["employer-filings", "show", jobId], "employer_filing_company_confirmation_required");
  await confirmCompany(jobId);
  expect(JSON.parse((await show(jobId)).stdout).sources).toEqual({
    "us-lca": { state: "unavailable" }, "ca-positive-lmia": { state: "unavailable" },
  });

  // Simulated XLSX local bytes. The product records their hash and only reads the
  // separately reviewed tabular extract. The publisher URL is never requested.
  const workbook = path.join(app.directory, "dataset.xlsx");
  const workbookBytes = Buffer.from([80, 75, 3, 4, 1, 2, 3]);
  await writeFile(workbook, workbookBytes);
  const extract = path.join(app.directory, "filings.csv");
  const usRows =
    "source_row,employer_name,locality,region,postal_code,case_number,case_status,decision_date,visa_class\n" +
    "10,Synthetic Legal Employer LLC,Boston,MA,02110,SYN-1,Certified,2024-07-12,H-1B\n" +
    "11,Synthetic Legal Employer LLC,Boston,MA,02110,SYN-2,Denied,2024-07-13,H-1B\n" +
    "12,Synthetic Legal Employer LLC,Boston,MA,02111,SYN-3,Certified,2024-07-14,H-1B\n" +
    "13,Synthetic Legal Employer LLC,Boston,MA,02110,SYN-4,Certified,2024-07-15,E-3 Australian\n";
  await writeFile(extract, usRows);
  const usReview = [
    "employer-filings", "review", jobId, "--provider", "us-lca",
    "--source-url", "https://www.dol.gov/media/LCA_Disclosure_Data_FY2024_Q4.xlsx",
    "--period", "FY2024Q4", "--published-on", "2024-11-15", "--worksheet", "Synthetic Filed Records",
    "--workbook", workbook, "--extract", extract,
    "--legal-name", "Synthetic Legal Employer LLC", "--locality", "Boston", "--region", "MA", "--postal-code", "02110",
  ];
  const preview = await output(usReview);
  expect(preview).toMatchObject({
    state: "preview",
    freshness: "stale",
    company: { name: "Synthetic Public Brand" },
    jurisdiction: "US",
    periodStart: "2024-07-01",
    periodEnd: "2024-09-30",
    workbookSha256: createHash("sha256").update(workbookBytes).digest("hex"),
    extractSha256: createHash("sha256").update(usRows).digest("hex"),
    legalEmployer: { name: "Synthetic Legal Employer LLC", postalCode: "02110" },
  });
  expect(preview.records).toEqual([
    { sourceRow: 10, caseNumber: "SYN-1", caseStatus: "Certified", decisionDate: "2024-07-12" },
    { sourceRow: 11, caseNumber: "SYN-2", caseStatus: "Denied", decisionDate: "2024-07-13" },
  ]);
  expect(preview.scope).toContain("do not establish current vacancy sponsorship");
  expect(JSON.parse((await show(jobId)).stdout).sources["us-lca"]).toEqual({ state: "unavailable" });
  const acceptUs = [...usReview, "--accept", preview.reviewFingerprint];
  const accepted = await output(acceptUs);
  expect(accepted.state).toBe("accepted");
  expect(await output(acceptUs)).toEqual(accepted);
  await error(["employer-filings", "show", other.job_id], "employer_filing_company_confirmation_required");
  await confirmCompany(other.job_id);
  expect(JSON.parse((await show(other.job_id)).stdout).sources["us-lca"]).toEqual(accepted);

  const changedRows = usRows.replace("SYN-1", "SYN-UPDATED");
  await writeFile(extract, changedRows);
  await error(acceptUs, "employer_filing_review_changed");
  const changedPreview = await output(usReview);
  await confirmCompany(jobId);
  await error([...usReview, "--accept", changedPreview.reviewFingerprint], "employer_filing_review_changed");
  await writeFile(extract, "bad,header\n");
  await error(usReview, "employer_filing_extract_invalid");
  expect(JSON.parse((await show(jobId)).stdout).sources["us-lca"]).toEqual(accepted);

  await writeFile(extract,
    "source_row,employer_name,locality,region,postal_code,program_stream,noc,approved_lmias,approved_positions\n" +
    "25,Synthetic Employer Ltd.,Toronto,Ontario,M5V 0A0,High Wage,21232,1,2\n",
  );
  const caReview = [
    "employer-filings", "review", jobId, "--provider", "ca-positive-lmia",
    "--source-url", "https://open.canada.ca/data/dataset/90fed587-1364-4f33-a9ee-208181dc0b97/resource/11111111-2222-4333-8444-555555555555/download/tfwp_2025q2_pos_en.xlsx",
    "--period", "2025Q2", "--published-on", "2025-11-15", "--worksheet", "Synthetic LMIA Counts",
    "--workbook", workbook, "--extract", extract,
    "--legal-name", "Synthetic Employer Ltd.", "--locality", "Toronto", "--region", "Ontario", "--postal-code", "M5V 0A0",
  ];
  await error([...caReview.slice(0, -1), "M5V 0A1"], "employer_filing_identity_needs_review");
  const caPreview = await output(caReview);
  expect(caPreview).toMatchObject({
    jurisdiction: "CA", periodStart: "2025-04-01", periodEnd: "2025-06-30",
    records: [{ sourceRow: 25, programStream: "High Wage", noc: "21232", approvedLmias: 1, approvedPositions: 2 }],
  });
  const caAccepted = await output([...caReview, "--accept", caPreview.reviewFingerprint]);
  expect(JSON.parse((await show(jobId)).stdout).sources).toEqual({
    "us-lca": accepted, "ca-positive-lmia": caAccepted,
  });
  expect(app.external.calls).toEqual([]);
});
