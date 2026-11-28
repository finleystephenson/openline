# Support and bookings, all hours

Who: Harbour Garage, five staff, a busy phone. Customers ring, text and message on WhatsApp about faults, invoices and MOT bookings, mostly while the workshop is closed or everyone is under a car.

## Set up (30 minutes)
1. Run the connector and follow [docs/set-up-your-business.md](../docs/set-up-your-business.md). In `facts.md`, write down what customers actually ask: opening hours, MOT and service prices, what a recheck costs, how long repairs take, the refund and goodwill rules, and the limit above which a person decides.
2. Install the `support` and `bookings` playbooks (docs/skills.md). Connect the garage's calendar.
3. In business.md, set the bookings rules: 45-minute MOT slot, 15-minute buffer, free cancellation up to 24 hours, one reminder the day before, 15 minutes' grace before a no-show.
4. Sending mode: the AI answers booking and opening-hours questions on its own; everything about money waits in the approval queue.

## What happens
- 21:40, a text: "Car's making a grinding noise since you did the brakes." Support finds the job, acknowledges it, offers the first free recheck slot, and hands to the head mechanic because a possible workmanship fault is outside policy. The note says what was fixed, what the customer said and a suggested reply.
- 07:10, WhatsApp: "Can I move Thursday to Friday?" Bookings finds the booking, offers two real Friday slots, confirms the details back, moves it and removes the old one.
- A customer's AI assistant asks for a Saturday MOT. It stays a request until the owner of the car confirms; then it enters the diary.
- A refund request goes straight to staff. The AI never promises one.
- A no-show gets one kind message with two new slots, not a charge.

## Taking over
Open `/staff`: approve waiting drafts, or take any conversation over mid-way and hand it back ([docs/staff.md](../docs/staff.md)). The customer never repeats themselves, because the memory travels with the conversation.

## Keep improving
Every wrong or thin answer is usually a missing line in `facts.md`. Add it, run `pnpm eval`, and the next customer gets it right.
