import { test as appTest } from "../harness/fixtures.js";

// Keep the full search workflow active while acquisition tests exercise its
// external request ordering. A posting-page lookup gets a terminal response.
export const testWithUnavailablePostingPages = appTest.extend<{ unavailableAssessmentPages: void }>({
  unavailableAssessmentPages: [async ({ app }, use) => {
    const finished = use().then(() => null);
    while (true) {
      const page = await Promise.race([finished,
        app.external.next({ timeout: 95_000, match: call => call.path === "/posting-page" })]);
      if (!page) return;
      page.raw("This synthetic posting is unavailable.", { status: 404 });
    }
  }, { auto: true }],
});

export function linkedinCard(id: number) {
  return linkedinLocatedCard(id, "");
}

export function linkedinDescription(text: string) {
  return `<div class="show-more-less-html__markup"><p>${text}</p></div>`;
}

export function linkedinLocatedCard(id: number, location: string, title = "Synthetic Systems Engineer") {
  return `<div class="base-search-card"><a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/synthetic-engineer-${id}"><span class="sr-only">${title}</span></a><h4 class="base-search-card__subtitle">Synthetic Board Company</h4><div class="base-search-card__metadata"><span class="job-search-card__location">${location}</span></div></div>`;
}
