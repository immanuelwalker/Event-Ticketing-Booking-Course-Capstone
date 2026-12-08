import { registerEventRoutes } from "./events.js";
import { registerBookingRoutes } from "./bookings.js";

/**
 * Attach every API route to the router. The services are handed in, so the
 * routes never import them (and so never reach past them).
 */
export function registerApiRoutes(router, { eventService, bookingService }) {
  registerEventRoutes(router, { eventService });
  registerBookingRoutes(router, { bookingService });
}