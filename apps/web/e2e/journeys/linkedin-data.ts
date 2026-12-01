export function linkedinCard(id: number) {
  return linkedinLocatedCard(id, "");
}

export function linkedinLocatedCard(id: number, location: string) {
  return `<div class="base-search-card"><a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/synthetic-engineer-${id}"><span class="sr-only">Synthetic Systems Engineer</span></a><h4 class="base-search-card__subtitle">Synthetic Board Company</h4><div class="base-search-card__metadata"><span class="job-search-card__location">${location}</span></div></div>`;
}
