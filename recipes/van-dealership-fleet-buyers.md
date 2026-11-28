# A van dealership finding fleet buyers

Who: a dealership in Leeds selling commercial vans. Goal: 10 fleet enquiries from firms near Leeds that bought vans 2-4 years ago (their replacement window).

## What the data can and cannot say
Companies House does not list vehicles. It does show signals that point to fleets:
- **Charges** (`/company/{number}/charges`): vehicle or asset finance registered against a company. A charge dated 2-4 years ago, still outstanding or just satisfied, is a good replacement signal. It shows finance exists, not that it was for vans. Say "asset finance registered in <month year>" and never "you bought vans".
- **SIC codes** of firms that run fleets: 43xxx construction trades, 49410 road freight, 81210 cleaning, 56210 catering, 53202 couriers.
- **Active, growing:** recent accounts, new officers, address changes, and job ads for drivers or engineers.
Other sources: the firm's own site (fleet photos, "our vans"), local news, and the dealership's own sales records (the best list, and sellable to the dealer's own past customers under soft opt-in; see the-rules).

## Steps
1. Setup: proof is the dealership's real trade accreditations and named customers who agree to be named.
2. "Find limited companies within 20 miles of LS1 with SIC 43210, 43220, 43999, 49410, 53202 or 81210, active, with a charge registered between Nov 2022 and Nov 2024. Companies House." The skill calls advanced search, then charges for each, and checks each firm's real trading address on its site.
3. "Research the top 10." The brief includes: charge date and lender, any job ads for drivers, new depots. Sole traders are flagged and removed from email outreach.
4. "Write emails." Example shape (62 words):
   > Subject: Van replacement
   > Hi Dan, I saw Northern Heating registered vehicle finance in June 2023, and you are advertising for two more engineers. Vans bought around then are reaching the point where servicing costs overtake value. We run a fleet review for firms your size: which vans to swap first, with prices. Is a replacement plan something you are looking at this year? Sam, Aire Vans, 12 Mill Lane, Leeds. Reply "no" to stop hearing from us.
5. Calls: the connector can place or script a call for the sales team. Check CTPS first.
6. Follow-up: three touches, third by phone.
Review at week 4 with learn: replies vs the held-out group.
