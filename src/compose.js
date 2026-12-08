import { createApp } from "./http/app.js";
import { registerApiRoutes } from "./http/routes/index.js";
import { createMemoryRepository } from "./repositories/memory.js";
import { createMockPaymentGateway } from "./lib/mockPaymentGateway.js";
import { createEventService } from "./services/eventService.js";
import { createBookingService } from "./services/bookingService.js";

// THE COMPOSITION ROOT: the one place where the pieces are plugged together.
//
//   repository  +  payment gateway   ->  services  ->  routes  ->  server
//
// Every other file receives what it needs as an argument. This file is the
// only one that knows which repository and which gateway are in use. In
// Build 5 it will build a SQLite repository instead, and nothing else changes.
//
// Tests call this too, passing their own repository, gateway or clock.

export function createFullApp({
  publicDir = null,
  logger = console,
  maxBodyBytes,
  repo = createMemoryRepository(),
  paymentGateway = createMockPaymentGateway(),
  now,
} = {}) {
  const { server, router } = createApp({ publicDir, logger, maxBodyBytes });

  const eventService = createEventService({ repo });
  const bookingService = createBookingService({ repo, paymentGateway, now });
  registerApiRoutes(router, { eventService, bookingService });

  return { server, router, repo, paymentGateway, eventService, bookingService };
}