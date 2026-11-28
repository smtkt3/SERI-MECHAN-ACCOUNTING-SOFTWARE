import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { LivenessResponse } from '@erp/contracts';
import type { FastifyReply } from 'fastify';
import { Public } from '../../../core/authorization/decorators';
import { HealthService } from '../application/health.service';

@ApiTags('System Health')
@Public()
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  @ApiOperation({
    summary: 'API process liveness probe',
    description:
      'Verifies the NestJS + Fastify process is running without requiring remote database connectivity.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Process is alive and serving via Fastify.',
  })
  getLive(): LivenessResponse {
    return this.healthService.getLiveness();
  }

  @Get('ready')
  @ApiOperation({
    summary: 'API dependency readiness probe',
    description:
      'Actively verifies mandatory PostgreSQL connectivity and reports optional dependency states. Returns 503 when mandatory dependencies are unconfigured or unreachable.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'All mandatory dependencies verified as ready.',
  })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'One or more mandatory dependencies are unconfigured or unreachable.',
  })
  async getReady(@Res() reply: FastifyReply): Promise<void> {
    const readiness = await this.healthService.getReadiness();
    const statusCode =
      readiness.status === 'ready' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;

    await reply.status(statusCode).send(readiness);
  }
}
