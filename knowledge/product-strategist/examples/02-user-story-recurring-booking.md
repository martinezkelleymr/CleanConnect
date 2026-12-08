# Worked example: user story with acceptance criteria

**Story:** As a homeowner in Broward, I want my cleaning to repeat every two weeks with the same pro, so that I don't have to rebook each time.

**Why (metrics):** recurring homeowners have about $520 contribution LTV vs. one-off bookings (docs/01-business-model.md §5). Target: 35% of second bookings become recurring within 60 days. Events: `recurring_offer_shown`, `recurring_enabled`, `recurring_cancelled`.

**Pricing rule:** recurring bookings get 10% off the service price; the 7% booking fee and 13% commission apply to the discounted price (the pro's payout falls with it, so the pro must accept the series at that price).

```gherkin
Feature: Recurring cleanings

  Scenario: Customer turns on biweekly repeat after a completed booking
    Given my $175.00 booking with Ana was completed and rated 5 stars
    When I choose "Repeat every 2 weeks" and confirm
    Then Ana gets a request for the series at $157.50 per visit
    And I see "Waiting for Ana to accept" / "Esperando que Ana acepte"

  Scenario: Pro accepts the series
    Given Ana has a pending recurring request
    When Ana accepts
    Then the next 3 visits appear in both calendars
    And my card is held 24 hours before each visit, not at signup

  Scenario: Customer skips one visit
    Given I have an active biweekly series
    When I skip the March 12 visit more than 24 hours before it starts
    Then no fee is charged and the series continues on March 26
```

**Out of scope:** weekly/monthly cadences (next release), switching pros inside a series.
**Definition of done:** EN/ES copy, RLS for `booking_series`, pgTAP + Playwright tests, security sign-off (payments), QA go.
