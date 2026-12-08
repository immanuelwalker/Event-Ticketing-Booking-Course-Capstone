# API examples

One `curl` example for every call, in the order of the story: **create, publish, book, pay**. Then cancelling, and the errors you should expect.

## Before you start

Start the server in one terminal and leave it running:

```bash
npm start
```

Open a **second** terminal for the commands below. They are written for a shell such as Git Bash, macOS Terminal or Linux. **Windows PowerShell users: use the PowerShell section at the bottom.**

Prefer to just watch it work? `npm run api-demo` plays this whole story for you and prints every request and answer.

### Setup (run this once)

```bash
BASE=http://127.0.0.1:3000

# Pulls one text field out of a JSON answer, so we can reuse ids. No extra tools needed.
field() { sed "s/.*\"$1\":\"\([^\"]*\)\".*/\1/"; }
```

### How to read the examples

- `-s` hides curl's progress bar. `-w "\nHTTP %{http_code}\n"` prints the status code after the answer.
- `-H "x-user-id: org-1"` says **who is calling**. Until real login arrives in Build 7, you identify yourself with this header. `org-1` is the organizer and `ada` is an attendee.
- Money is in **kobo**. 1,500,000 kobo is ₦15,000.
- Every error looks the same: `{"error":{"code":"...","message":"..."}}`.

## 1. Check the server is alive

```bash
curl -s -w "\nHTTP %{http_code}\n" $BASE/health
```

You should see `{"status":"ok"}` and `HTTP 200`.

## 2. Create an event (S02)

The organizer creates an event. It starts as a **draft**, so nobody else can see it yet.

```bash
RESPONSE=$(curl -s -X POST $BASE/api/events \
  -H "x-user-id: org-1" -H "Content-Type: application/json" \
  -d '{"title":"Intro to SQL Workshop","city":"Abuja","venue":"Hub One, Wuse 2","date":"2026-11-14T10:00:00+01:00"}')
echo "$RESPONSE"
EVENT_ID=$(echo "$RESPONSE" | field id)
echo "EVENT_ID=$EVENT_ID"
```

You should see the new event with `"status":"draft"`, `"organizerId":"org-1"` and an empty `"tiers":[]`. The status is **201 Created**. The date is stored in UTC, so 10:00 in Abuja (+01:00) appears as 09:00.

## 3. Add a ticket tier (S03)

```bash
RESPONSE=$(curl -s -X POST $BASE/api/events/$EVENT_ID/tiers \
  -H "x-user-id: org-1" -H "Content-Type: application/json" \
  -d '{"name":"Student","priceKobo":1500000,"capacity":3}')
echo "$RESPONSE"
TIER_ID=$(echo "$RESPONSE" | field id)
echo "TIER_ID=$TIER_ID"
```

You should see `"sold":0` and `"seatsLeft":3`.

## 4. The public cannot see a draft

```bash
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?q=sql"
```

You should see `{"events":[]}`. The event is still a draft.

## 5. Publish the event (S04)

```bash
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/events/$EVENT_ID/publish -H "x-user-id: org-1"
```

You should see `"status":"published"`. To take it off the public list again, replace `publish` with `unpublish`. Its bookings are kept.

## 6. Search, filter and sort (S05)

These need no `x-user-id`. They show only **published** events. Try each one.

```bash
# text in the title or venue, any capitals
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?q=SQL"

# one city, any capitals, sorted cheapest first
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?city=abuja&sort=price"

# cheapest tier at most 20,000 naira (2,000,000 kobo)
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?maxPriceKobo=2000000&sort=price"

# up to and including 14 November 2026 (the whole day counts)
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?to=2026-11-14&sort=date"

# only events that still have seats, most seats first
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?onlyAvailable=true&sort=availability"
```

The options are `q`, `city`, `from`, `to`, `maxPriceKobo`, `onlyAvailable` and `sort` (`date`, `price` or `availability`). Each result shows the cheapest tier and the total seats left. Look at one event with its tiers:

```bash
curl -s -w "\nHTTP %{http_code}\n" $BASE/api/events/$EVENT_ID
```

## 7. Book tickets (S06)

Ada books 2 of the 3 seats. The booking starts as **pending**.

```bash
RESPONSE=$(curl -s -X POST $BASE/api/bookings \
  -H "x-user-id: ada" -H "Content-Type: application/json" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":2}")
echo "$RESPONSE"
REFERENCE=$(echo "$RESPONSE" | field reference)
echo "REFERENCE=$REFERENCE"
```

You should see `"status":"pending"`, `"totalKobo":3000000` and a short `reference` such as `K7M2-9QXP`. The status is **201 Created**.

## 8. Pay with a mock payment (S07)

You never send a card number. You send a **payment token**. `tok_success` always works and `tok_declined` always fails.

First, a declined card. The booking stays pending:

```bash
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H "x-user-id: ada" -H "Content-Type: application/json" \
  -d '{"paymentToken":"tok_declined"}'
```

You should see `PAYMENT_DECLINED` and **HTTP 402**. Check the booking is still pending:

```bash
curl -s -w "\nHTTP %{http_code}\n" $BASE/api/bookings/$REFERENCE -H "x-user-id: ada"
```

Now try again with a card that works:

```bash
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H "x-user-id: ada" -H "Content-Type: application/json" \
  -d '{"paymentToken":"tok_success"}'
```

You should see `"status":"paid"`, the same `reference`, a `paidAt` time and a `chargeId`. The status is **200 OK**. The event now has 1 seat left:

```bash
curl -s -w "\nHTTP %{http_code}\n" $BASE/api/events/$EVENT_ID
```

## 9. Cancel an unpaid booking

Only unpaid bookings can be cancelled for now (paid ones need a refund, which comes in Build 8). Bola books the last seat and then cancels it.

```bash
RESPONSE=$(curl -s -X POST $BASE/api/bookings \
  -H "x-user-id: bola" -H "Content-Type: application/json" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":1}")
BOLA_REF=$(echo "$RESPONSE" | field reference)
echo "BOLA_REF=$BOLA_REF"

curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$BOLA_REF/cancel -H "x-user-id: bola"
```

You should see `"status":"cancelled"`. The seat is released, so it can be booked again.

## 10. The errors you should expect

Every one of these is a **different problem**, and every answer has the same shape.

```bash
# 401: nobody said who is calling (no x-user-id header)
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/events \
  -H "Content-Type: application/json" -d '{"title":"x"}'

# 400 VALIDATION: the event is missing its city, venue and date
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/events \
  -H "x-user-id: org-1" -H "Content-Type: application/json" -d '{"title":"x"}'

# 400 VALIDATION: 30 February does not exist
curl -s -w "\nHTTP %{http_code}\n" "$BASE/api/events?from=2026-02-30"

# 400 INVALID_JSON: the body is not JSON
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/events \
  -H "x-user-id: org-1" -H "Content-Type: application/json" -d '{not json'

# 403 FORBIDDEN: someone else's event
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/events/$EVENT_ID/unpublish -H "x-user-id: mallory"

# 403 FORBIDDEN: someone else's booking
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H "x-user-id: mallory" -H "Content-Type: application/json" -d '{"paymentToken":"tok_success"}'

# 409 SOLD_OUT: 3 seats, 2 are paid for, and Bola asks for 2 more
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings \
  -H "x-user-id: bola" -H "Content-Type: application/json" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":2}"

# 409 INVALID_TRANSITION: paying a booking that is already paid (the card is NOT charged again)
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H "x-user-id: ada" -H "Content-Type: application/json" -d '{"paymentToken":"tok_success"}'

# 409 INVALID_TRANSITION: paying a booking that was cancelled
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$BOLA_REF/pay \
  -H "x-user-id: bola" -H "Content-Type: application/json" -d '{"paymentToken":"tok_success"}'

# 409 ALREADY_CANCELLED: cancelling twice
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$BOLA_REF/cancel -H "x-user-id: bola"

# 400 VALIDATION: a card number is refused, never accepted or repeated back
curl -s -w "\nHTTP %{http_code}\n" -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H "x-user-id: ada" -H "Content-Type: application/json" -d '{"paymentToken":"4242424242424242"}'

# 404 NOT_FOUND: no such path
curl -s -w "\nHTTP %{http_code}\n" $BASE/api/nope

# 405 METHOD_NOT_ALLOWED: that path does not accept DELETE
curl -s -w "\nHTTP %{http_code}\n" -X DELETE $BASE/api/events
```

### What each status means

| Status | Meaning | Codes you will see |
|---|---|---|
| 200, 201 | It worked (201 means something was created) | |
| 400 | Your request is wrong | `VALIDATION`, `INVALID_JSON`, `INVALID_PATH` |
| 401 | We do not know who you are | `UNAUTHENTICATED` |
| 402 | The payment was declined | `PAYMENT_DECLINED` |
| 403 | You are known, but it is not yours | `FORBIDDEN` |
| 404 | It does not exist | `NOT_FOUND` |
| 405 | The path exists, but not for that method | `METHOD_NOT_ALLOWED` |
| 409 | Valid request, but it clashes with the current state | `SOLD_OUT`, `INVALID_STATE`, `INVALID_TRANSITION`, `ALREADY_CANCELLED` |
| 413 | The body is too big | `PAYLOAD_TOO_LARGE` |
| 500 | Our mistake. Nothing internal is ever shown | `INTERNAL_ERROR` |

## Windows PowerShell

In PowerShell, `curl` is a different command (an alias for `Invoke-WebRequest`), so always type **`curl.exe`**. PowerShell also handles quotes differently, so inside a single-quoted JSON body, write each `"` as `\"`. Variables use `$` and `ConvertFrom-Json` pulls fields out of an answer.

> I could run every command in the bash sections above against the real server. I could **not** run PowerShell here, so treat this section as untested. If a command fails, run `npm run api-demo` instead, which does the same story without any quoting, and tell me the error message.

```powershell
$BASE = "http://127.0.0.1:3000"

# 2. Create an event
$event = curl.exe -s -X POST "$BASE/api/events" -H "x-user-id: org-1" -H "Content-Type: application/json" `
  -d '{\"title\":\"Intro to SQL Workshop\",\"city\":\"Abuja\",\"venue\":\"Hub One, Wuse 2\",\"date\":\"2026-11-14T10:00:00+01:00\"}' | ConvertFrom-Json
$EVENT_ID = $event.id
$event

# 3. Add a ticket tier
$tier = curl.exe -s -X POST "$BASE/api/events/$EVENT_ID/tiers" -H "x-user-id: org-1" -H "Content-Type: application/json" `
  -d '{\"name\":\"Student\",\"priceKobo\":1500000,\"capacity\":3}' | ConvertFrom-Json
$TIER_ID = $tier.id
$tier

# 5. Publish
curl.exe -s -w "`nHTTP %{http_code}`n" -X POST "$BASE/api/events/$EVENT_ID/publish" -H "x-user-id: org-1"

# 6. Search (put the whole address in double quotes)
curl.exe -s -w "`nHTTP %{http_code}`n" "$BASE/api/events?city=abuja&sort=price"

# 7. Book
$booking = curl.exe -s -X POST "$BASE/api/bookings" -H "x-user-id: ada" -H "Content-Type: application/json" `
  -d "{\`"tierId\`":\`"$TIER_ID\`",\`"quantity\`":2}" | ConvertFrom-Json
$REFERENCE = $booking.reference
$booking

# 8. Pay (declined first, then a card that works)
curl.exe -s -w "`nHTTP %{http_code}`n" -X POST "$BASE/api/bookings/$REFERENCE/pay" -H "x-user-id: ada" -H "Content-Type: application/json" `
  -d '{\"paymentToken\":\"tok_declined\"}'
curl.exe -s -w "`nHTTP %{http_code}`n" -X POST "$BASE/api/bookings/$REFERENCE/pay" -H "x-user-id: ada" -H "Content-Type: application/json" `
  -d '{\"paymentToken\":\"tok_success\"}'
```

The same two rules convert any other example: use `curl.exe`, and write JSON in single quotes with `\"` for each inner quote.