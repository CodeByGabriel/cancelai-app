import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';

interface VitalsBody {
  readonly name: string;
  readonly value: number;
  readonly id: string;
  readonly label: string;
}

export function registerVitalsRoutes(app: FastifyInstance): void {
  app.post('/api/vitals', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as VitalsBody;

    if (!body || typeof body.name !== 'string' || typeof body.value !== 'number') {
      return reply.code(400).send({ success: false });
    }

    request.log.info(
      { vitals: { name: body.name, value: body.value, id: body.id, label: body.label } },
      'WebVitals',
    );

    return reply.code(204).send();
  });
}
