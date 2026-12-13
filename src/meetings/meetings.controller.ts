import {
  Controller,
  Post,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Body,
  UseGuards,
  Request,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { MeetingsService } from './meetings.service';
import { OptimalMeetingService } from './optimal-meeting.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateMeetingDto, ScanQrDto } from '../common/dto/api.dto';

@Controller('meetings')
export class MeetingsController {
  constructor(
    private meetingsService: MeetingsService,
    private optimalMeetingService: OptimalMeetingService,
  ) {}

  /**
   * Public Swap Certificate Verification (zero private PII exposed)
   * GET /meetings/verify/:ref
   */
  @Get('verify/:ref')
  async verifyCertificate(@Param('ref') ref: string) {
    return this.meetingsService.verifyCertificateByRef(ref);
  }

  /**
   * Feature 2 - Suggest optimal, equidistant & verified safe meeting locations between two users
   * GET /meetings/optimal-point?offerId=...&latA=...&lngA=...
   */
  @UseGuards(JwtAuthGuard)
  @Get('optimal-point')
  async suggestOptimalPoint(
    @Request() req: any,
    @Query('offerId') offerId?: string,
    @Query('partnerId') partnerId?: string,
    @Query('latA') latA?: string,
    @Query('lngA') lngA?: string,
    @Query('latB') latB?: string,
    @Query('lngB') lngB?: string,
  ) {
    return this.optimalMeetingService.suggestOptimalPoints({
      requesterId: req.user.sub,
      offerId,
      partnerId,
      latA: latA !== undefined ? parseFloat(latA) : undefined,
      lngA: lngA !== undefined ? parseFloat(lngA) : undefined,
      latB: latB !== undefined ? parseFloat(latB) : undefined,
      lngB: lngB !== undefined ? parseFloat(lngB) : undefined,
    });
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  async createMeeting(
    @Body() body: CreateMeetingDto,
    @Request() req: any,
  ) {
    if (!body.offerId || !body.proposedLocation || !body.scheduledAt) {
      throw new BadRequestException(
        'offerId, proposedLocation et scheduledAt sont requis',
      );
    }
    return this.meetingsService.createMeeting(
      body.offerId,
      req.user.sub,
      body.proposedLocation,
      new Date(body.scheduledAt),
      body.responderId,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Get('my-meetings')
  async getMyMeetings(@Request() req: any) {
    return this.meetingsService.getMyMeetings(req.user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Get('offer/:offerId')
  async getOfferMeetings(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Request() req: any,
  ) {
    return this.meetingsService.getMeetingsByOffer(offerId, req.user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/accept')
  async acceptMeeting(@Param('id', ParseUUIDPipe) meetingId: string, @Request() req: any) {
    return this.meetingsService.acceptMeeting(meetingId, req.user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/cancel')
  async cancelMeeting(
    @Param('id', ParseUUIDPipe) meetingId: string,
    @Body() body: { reason?: string },
    @Request() req: any,
  ) {
    return this.meetingsService.cancelMeeting(
      meetingId,
      req.user.sub,
      body?.reason,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('qr/scan')
  async scanQRCode(@Body() body: ScanQrDto, @Request() req: any) {
    if (!body?.payload) {
      throw new BadRequestException('payload QR requis');
    }
    return this.meetingsService.scanQRCode(body.payload, req.user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async getMeeting(
    @Param('id', ParseUUIDPipe) meetingId: string,
    @Request() req: any,
  ) {
    const meeting = await this.meetingsService.getMeetingForUser(
      meetingId,
      req.user.sub,
      req.user.role,
    );
    if (!meeting) throw new NotFoundException('Rendez-vous introuvable');
    return meeting;
  }
}
