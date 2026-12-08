# Market and pricing reference notes

Sources:
- https://stripe.com/pricing (card processing 2.9% + 30¢; Connect pricing)
- https://stripe.com/connect/pricing
- https://www.airdna.co/vacation-rental-data/app/us/florida/miami/overview (Miami short-term rental market)
- https://turno.com/pricing/ (STR cleaning marketplace benchmark)
- https://www.thumbtack.com/p/house-cleaning-prices (US house-cleaning price ranges)
- https://carta.com/data/ (pre-seed/seed SAFE terms benchmarks)
- Internal: docs/01-business-model.md (sources S1–S25, assumptions marked [A])

Notes used in CleanConnect requirements (verify the live page before quoting a number externally):
- Payments cost is a real variable cost per booking: 2.9% + 30¢ on what the customer pays, plus Connect account/payout fees (budget $0.50/booking).
- STR hosts value reliability and turnover speed over price; Turno-style marketplaces charge hosts a subscription and let cleaners set prices, which is why CleanConnect has a Host plan ($10/property/month).
- Take rate 20% (7% customer booking fee + 13% pro commission) sits inside the typical home-services marketplace range (15–30%).
- Seasonality: South Florida STR demand peaks in winter/spring (Dec–Apr); plan supply recruiting ahead of it.
