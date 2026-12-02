import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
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
  async getCycle(@Param('id') id: string, @Request() req: any) {
    return this.cyclesService.getCycleById(id, req.user.sub);
  }

  @Patch(':id/accept')
  async acceptCycle(@Param('id') id: string, @Request() req: any) {
    return this.cyclesService.acceptCycle(id, req.user.sub);
  }

  @Patch(':id/reject')
  async rejectCycle(@Param('id') id: string, @Request() req: any) {
    return this.cyclesService.rejectCycle(id, req.user.sub);
  }

  @Post(':id/messages')
  async addMessage(
    @Param('id') id: string,
    @Body('content') content: string,
    @Request() req: any,
  ) {
    return this.cyclesService.addCycleMessage(id, req.user.sub, content);
  }

  @Patch(':id/complete')
  async completeCycle(@Param('id') id: string, @Request() req: any) {
    return this.cyclesService.completeCycle(id, req.user.sub);
  }
}
