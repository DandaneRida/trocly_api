import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { ReportStatus } from '../reports/report.entity';
import { ListingStatus } from '../listings/listing.entity';

@Controller('admin')
export class AdminController {
  constructor(private adminService: AdminService) {}

  @Post('login')
  async adminLogin(@Body() body: { email: string; password: string }) {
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
  ) {
    return this.adminService.createUser(body);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('users/:id')
  async updateUser(
    @Param('id') id: string,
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
  ) {
    return this.adminService.updateUser(id, body);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete('users/:id')
  async deleteUser(@Param('id') id: string) {
    return this.adminService.deleteUser(id);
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
  async approveListing(@Param('id') id: string) {
    return this.adminService.approveListing(id);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('listings/:id/reject')
  async rejectListing(
    @Param('id') id: string,
    @Body() body?: { reason?: string },
  ) {
    return this.adminService.rejectListing(id, body?.reason);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Patch('listings/:id/status')
  async updateListingStatus(
    @Param('id') id: string,
    @Body() body: { status: ListingStatus },
  ) {
    return this.adminService.updateListingStatus(id, body.status);
  }

  @UseGuards(JwtAuthGuard, AdminGuard)
  @Delete('listings/:id')
  async deleteListing(@Param('id') id: string) {
    return this.adminService.deleteListing(id);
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
    @Param('id') reportId: string,
    @Body()
    body: {
      status?: ReportStatus;
      archiveListing?: boolean;
      adminNotes?: string;
    },
  ) {
    return this.adminService.resolveReport(
      reportId,
      body?.status || ReportStatus.RESOLVED,
      body?.archiveListing === true,
      body?.adminNotes,
    );
  }
}
