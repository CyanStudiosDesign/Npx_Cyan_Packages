import { defineRoute } from '@cyanstudios/sdk/server';

// GET /api/custom/project/hello. Remove auth:'public' for the admin-only default.
export default defineRoute({
  method: 'GET',
  path: '/hello',
  auth: 'public',
  handler(ctx) {
    return ctx.json({ message: 'Hello from your Harbour project.' });
  },
});
