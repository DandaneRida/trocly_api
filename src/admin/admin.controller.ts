import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Body,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { RateLimit } from '../common/guards/rate-limit.guard';
import { AdminLoginDto } from '../common/dto/api.dto';
import { ReportStatus } from '../reports/report.entity';
import { ListingStatus } from '../listings/listing.entity';

@Controller('admin')
export class AdminController {
  constructor(private adminService: AdminService) {}

  @Post('login')
  @RateLimit(5, 60_000)
  async adminLogin(@Body() body: AdminLoginDto) {
    return this.adminService.loginAdmin(body?.email, body?.password);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('dashboard')
  async getDashboard() {
    return this.adminService.getDashboardStats();
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('system-health')
  async getSystemHealth() {
    return this.adminService.getSystemHealth();
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('ai-cycles')
  async getAiAndCycles() {
    return this.adminService.getAiAndCyclesOverview();
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('audit-logs')
  async getAuditLogs(@Query('limit') limit?: string) {
    return this.adminService.getAuditLogs(
      limit ? Math.min(parseInt(limit, 10) || 100, 300) : 100,
    );
  }

  // ==================== USERS CRUD ====================

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('users')
  async getUsers(@Query('search') search?: string) {
    return this.adminService.getAllUsers(search, 200);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('users')
  async createUser(
    @Body()
    body: {
      displayName: string;
      email?: string;
      password?: string;
      whatsappNumber: string;
      cityId?: number;
      role?: string;
      whatsappVerified?: boolean;
    },
    @Request() req: any,
  ) {
    return this.adminService.createUser(
      body,
      req?.user?.email || req?.user?.sub,
    );
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('users/:id')
  async updateUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body: {
      displayName?: string;
      email?: string;
      password?: string;
      whatsappNumber?: string;
      cityId?: number;
      role?: string;
      isActive?: boolean;
      whatsappVerified?: boolean;
    },
    @Request() req: any,
  ) {
    return this.adminService.updateUser(
      id,
      body,
      req?.user?.email || req?.user?.sub,
    );
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete('users/:id')
  async deleteUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: any,
  ) {
    return this.adminService.deleteUser(id, req?.user?.email || req?.user?.sub);
  }

  // ==================== LISTINGS PRE-PUBLICATION REVIEW & CRUD ====================

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('listings/pending')
  async getPendingListings() {
    return this.adminService.getPendingListings(100);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('listings/translate-all')
  async translateAllListings() {
    return this.adminService.translateAllListings();
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('listings')
  async getListings(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('search') search?: string,
  ) {
    return this.adminService.getAllListings({ status, category, search }, 200);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('listings/:id/approve')
  async approveListing(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: any,
  ) {
    return this.adminService.approveListing(id, req?.user?.email || req?.user?.sub);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('listings/:id/reject')
  async rejectListing(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: { reason?: string },
    @Request() req?: any,
  ) {
    return this.adminService.rejectListing(
      id,
      body?.reason,
      req?.user?.email || req?.user?.sub,
    );
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('listings/:id/status')
  async updateListingStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { status: ListingStatus },
    @Request() req: any,
  ) {
    return this.adminService.updateListingStatus(
      id,
      body.status,
      req?.user?.email || req?.user?.sub,
    );
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete('listings/:id')
  async deleteListing(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: any,
  ) {
    return this.adminService.deleteListing(id, req?.user?.email || req?.user?.sub);
  }

  // ==================== EXCHANGES, REPORTS, METRICS ====================

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('exchanges')
  async getRecentExchanges() {
    return this.adminService.getRecentExchanges(50);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('reports')
  async getReports(@Query('status') status?: ReportStatus) {
    return this.adminService.getReports(status, 100);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('pending-reports')
  async getPendingReports() {
    return this.adminService.getPendingReports(50);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('top-users')
  async getTopUsers() {
    return this.adminService.getTopUsers(10);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Get('popular-categories')
  async getPopularCategories() {
    return this.adminService.getPopularCategories(10);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('reports/:id/resolve')
  async resolveReport(
    @Param('id', ParseUUIDPipe) reportId: string,
    @Body()
    body: {
      status?: ReportStatus;
      archiveListing?: boolean;
      adminNotes?: string;
    },
    @Request() req: any,
  ) {
    return this.adminService.resolveReport(
      reportId,
      body?.status || ReportStatus.RESOLVED,
      body?.archiveListing === true,
      body?.adminNotes,
      req?.user?.email || req?.user?.sub,
    );
  }
}
