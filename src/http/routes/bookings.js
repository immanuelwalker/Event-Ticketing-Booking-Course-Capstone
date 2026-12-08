// BOOKING ROUTES: book, pay, cancel and look at a booking.
// Same rules as the event routes: translate, call one service function, answer.

const caller = (headers) => headers["x-user-id"];

export function registerBookingRoutes(router, { bookingService }) {
  // S06: book tickets
  router.post("/api/bookings", async ({ headers, body }) => {
    const booking = await bookingService.bookTickets({ userId: caller(headers), input: body });
    return {
      status: 201,
      body: booking,
      headers: { Location: `/api/bookings/${booking.reference}` },
    };
  });

  // Look at one of your own bookings
  router.get("/api/bookings/:reference", async ({ headers, params }) => {
    const booking = await bookingService.getBooking({
      userId: caller(headers),
      reference: params.reference,
    });
    return { status: 200, body: booking };
  });

  // S07: pay with a mock payment token
  router.post("/api/bookings/:reference/pay", async ({ headers, params, body }) => {
    const booking = await bookingService.payBooking({
      userId: caller(headers),
      reference: params.reference,
      input: body,
    });
    return { status: 200, body: booking };
  });

  // Cancel an unpaid booking
  router.post("/api/bookings/:reference/cancel", async ({ headers, params }) => {
    const booking = await bookingService.cancelBooking({
      userId: caller(headers),
      reference: params.reference,
    });
    return { status: 200, body: booking };
  });
}