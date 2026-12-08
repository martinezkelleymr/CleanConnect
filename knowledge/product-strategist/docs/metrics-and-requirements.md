# Metrics and writing requirements

Sources:
- https://a16z.com/13-metrics-for-marketplace-companies/ (marketplace metrics)
- https://www.atlassian.com/agile/project-management/user-stories (user stories)
- https://cucumber.io/docs/gherkin/reference/ (Given/When/Then acceptance criteria)

- Marketplace metrics to track: GMV, take rate and net revenue, **liquidity** (share of booking requests matched within X hours), fill time, repeat rate / cohort retention, contribution margin per booking, CAC by channel, LTV:CAC, supply utilization (booked hours / available hours), ratings, dispute and refund rate.
- North-star for CleanConnect: **completed bookings per week with rating ≥ 4.5**.
- User stories: "As a <role>, I want <capability>, so that <benefit>", small enough for one release, each with testable acceptance criteria (Given/When/Then), EN/ES copy, analytics events and a definition of done.
- Gherkin keywords: `Feature`, `Scenario`, `Given` (context), `When` (action), `Then` (outcome), `And`/`But`; one behaviour per scenario.
