import { defineJob } from '@cyanstudios/sdk/server';

// Select project.example as a task integration in Automations to run this handler.
export default defineJob({
  name: 'example',
  handler(ctx, event) {
    ctx.log.info('The project example job ran.');
    // Persist related work explicitly: ctx.asSystem().records.create(...).
    // Job delivery is at least once; deduplicate using your application's event key.
  },
});
