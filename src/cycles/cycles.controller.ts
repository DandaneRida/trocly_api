import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  ParseUUIDPipe,
  Body,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { CyclesService } from './cycles.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('cycles')
@UseGuards(JwtAuthGuard)
export class CyclesController {
  constructor(private readonly cyclesService: CyclesService) {}

  /**
   * Detect elementary 3-way barter cycles (A -> B -> C -> A) in the active listings graph
   */
  @Get('discover')
  async discoverCycles(@Request() req: any, @Query('limit') limit?: string) {
    return this.cyclesService.detectCyclesForUser(
      req.user.sub,
      limit ? parseInt(limit, 10) : 12,
    );
  }

  /**
   * List active / proposed / completed 3-way cycles involving the authenticated user
   */
  @Get('my')
  async getMyCycles(@Request() req: any) {
    return this.cyclesService.getMyCycles(req.user.sub);
  }

  /**
   * Propose a detected 3-way cycle to the other 2 participants
   */
  @Post('propose')
  async proposeCycle(
    @Request() req: any,
    @Body()
    body: {
      listingAId: string;
      listingBId: string;
      listingCId: string;
      matchScore?: number;
      message?: string;
    },
  ) {
    return this.cyclesService.proposeCycle(req.user.sub, body);
  }

  @Get(':id')
  async getCycle(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) {
    return this.cyclesService.getCycleById(id, req.user.sub);
  }

  @Patch(':id/accept')
  async acceptCycle(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) {
    return this.cyclesService.acceptCycle(id, req.user.sub);
  }

  @Patch(':id/reject')
  async rejectCycle(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) {
    return this.cyclesService.rejectCycle(id, req.user.sub);
  }

  @Post(':id/messages')
  async addMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('content') content: string,
    @Request() req: any,
  ) {
    return this.cyclesService.addCycleMessage(id, req.user.sub, content);
  }

  @Patch(':id/complete')
  async completeCycle(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) {
    return this.cyclesService.completeCycle(id, req.user.sub);
  }

  /**
   * Optimal 3-way equidistant public meeting spot with per-member distances
   * GET /cycles/:id/meeting-point
   */
  @Get(':id/meeting-point')
  async getMeetingPoint(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) {
    return this.cyclesService.getOptimalMeetingPoint(id, req.user.sub);
  }

  /**
   * Generate personal signed HMAC-SHA256 QR token for a 3-way accepted cycle
   * GET /cycles/:id/qr
   */
  @Get(':id/qr')
  async getCycleQr(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) {
    return this.cyclesService.getMyCycleQr(id, req.user.sub);
  }

  /**
   * Scan a partner's 3-way QR token; auto-completes cycle when all 3 legs are verified
   * POST /cycles/:id/scan-qr
   */
  @Post(':id/scan-qr')
  async scanCycleQr(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('payload') payload: string,
    @Request() req: any,
  ) {
    return this.cyclesService.scanCycleQr(id, req.user.sub, payload);
  }
}
