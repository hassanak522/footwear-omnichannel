import {EcomContentController,EcomPublicContentController} from './ecom-content';
import {EcomDashboardController} from './ecom-dashboard';
import {EcomClosingController} from './ecom-closing';
import {EcomFinanceController} from './ecom-finance';
import {EcomRemittanceController} from './ecom-remittances';
import {EcomReturnCustomer,EcomReturnAdmin,EcomReturnStock} from './ecom-returns';
import {EcomShippingController,EcomDispatchController} from './ecom-shipping';
import {EcomCodController} from './ecom-cod';
import {EcomOrders,EcomCheckoutController,EcomOrderController} from './ecom-orders';
import {EcomCatalog,EcomPartnerCatalog,EcomPublicCatalog,EcomWarehouseCatalog} from './ecom-catalog';
import { EcomLoginThrottle } from './ecom-login-throttle';
import {
  EcomAdministrationController,
  EcomSecurityController,
  EcomSecurityService
} from './ecom-security';
import {
  EcomAuthController,
  EcomBusinessController,
  EcomFoundationService,
  EcomSessionGuard
} from './ecom-foundation';
import {RuntimeConfigurationController} from './runtime-configuration';
import {EnterpriseSearchController} from './enterprise-search';
import {OperationalSuppliesController} from './operational-supplies';
import { HrPerformanceController } from './hr-performance';
import { HrEmployeeAccountsController } from './hr-employee-accounts';
import { HrEmployeeSelfServiceController } from './hr-employee-self-service';
import { HrPayrollExecutionController } from './hr-payroll-execution';
import {HrPayrollSettlementController} from './hr-payroll-settlement';
import {HrPayrollReportingController} from './hr-payroll-reporting';
import { HrPayrollAdvancedController } from './hr-payroll-advanced';
import { HrPayrollController } from './hr-payroll';
import { HrLeaveCancellationController } from './hr-leave-cancellation';
import { HrWorkforceAmendmentsController } from './hr-workforce-amendments';
import { HrWorkforceCalendarController } from './hr-workforce-calendar';
import { HrWorkforceReportingController } from './hr-workforce-reporting';
import { HrWorkforceResolutionController } from './hr-workforce-resolution';
import { HrWorkforceController } from './hr-workforce';
import { HrAdministrationController } from './hr-administration';
import { HrLifecycleController } from './hr-lifecycle';
import { HrManagementController } from './hr-management';
import { ExpenseManagementController } from './expense-management';
import { InventoryCostingController } from './inventory-costing';
import { ProcurementExecutionController } from './procurement-execution';
import { ProcurementController } from './procurement';
import { EnterpriseChannelsController } from './enterprise-channels';
import { EnterpriseConfigurationController } from './enterprise-configuration';
import { WholesaleExecutionController } from './wholesale-execution';
import { WholesaleController } from './wholesale';
import { BusinessIntelligenceController } from './business-intelligence';
import { PosFinancialCorrectionController } from './pos-financial-corrections';
import { PosClearanceController } from './pos-clearance';
import { ClearanceCampaignController } from './clearance-campaigns';
import { RetailFinanceCaseworkController } from './retail-finance-casework';
import { FinanceCommandCenterController } from './finance-command-center';
import { FinanceCaseworkController } from './finance-casework';
import { FinanceOperationsController } from './finance-operations';
import { FinanceVerificationController } from './finance-verification';
import { FinanceReconciliationController } from './finance-reconciliation';
import { FinanceAuditReadController } from './finance-audit-read';
import { FinanceGuardrailsController } from './finance-guardrails';
import { FinanceAuditController } from './finance-audit';
import { FinanceControlsV2Controller } from './finance-controls-v2';
import { FinanceExtensionController } from './finance-extension';
import { RetailFinanceController } from './retail-finance';
import { FinanceManagementController } from './finance-management';
import { DrawerMovementController, SettlementController } from './finance-controls';
import { CashReconciliationController } from './cash-reconciliation';
import { PaymentReportsController } from './payment-reports';
import { PaymentExceptionsController } from './payment-exceptions';
import { CheckoutFoundationController } from './checkout-foundation';
import { CustomerFinanceController } from './customer-finance';
import { Module, Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Db } from './db';
import { AuthController, AuthService, JwtStrategy, RolesGuard } from './auth';
import { CatalogController } from './catalog';
import { InventoryController, InventoryService } from './inventory';
import { TransfersController, TransfersService } from './transfers';
import { PosController, PosService } from './pos';
import { HqController } from './hq';
import { AgingInventoryController } from './aging-inventory';
import { StockoutIntelligenceController } from './stockout-intelligence';
import { AvailabilityAdjustedDemandController } from './availability-adjusted-demand';
import { OperationsController } from './operations';
import { PurchasingController, StockCountsController, RetailController, GovernanceController } from './enterprise';
import { PosReviewController } from './pos-review';
import { RetailOpsController } from './retail-ops';
import { StaffController, StaffManagementController, ReplenishmentController } from './retail-extensions';
import { StoreController, OrdersController, OnlineService } from './online';
@Controller() class HealthController { @Get('health') health(){return {status:'ok'};} }
@Module({imports:[ConfigModule.forRoot({isGlobal:true,envFilePath:['apps/api/.env','.env']}),PassportModule,JwtModule.register({secret:process.env.JWT_SECRET,signOptions:{expiresIn:'1h'}})],controllers: [EcomContentController,EcomPublicContentController,EcomDashboardController,EcomClosingController,EcomFinanceController,EcomRemittanceController,EcomReturnCustomer,EcomReturnAdmin,EcomReturnStock,EcomShippingController,EcomDispatchController,EcomCodController,EcomCheckoutController,EcomOrderController,EcomPartnerCatalog,EcomPublicCatalog,EcomWarehouseCatalog,EcomAuthController,EcomBusinessController,EcomSecurityController,EcomAdministrationController,EnterpriseSearchController,OperationalSuppliesController,
    HrPayrollExecutionController,
    HrManagementController,HrLifecycleController,HrAdministrationController,HrWorkforceController,HrWorkforceResolutionController,
    HrPerformanceController, HrEmployeeSelfServiceController, HrEmployeeAccountsController,HrWorkforceReportingController,HrWorkforceCalendarController,HrWorkforceAmendmentsController,HrLeaveCancellationController,HrPayrollController,HrPayrollAdvancedController,HrPayrollReportingController,HrPayrollSettlementController,ExpenseManagementController,InventoryCostingController,ProcurementController, ProcurementExecutionController,EnterpriseChannelsController,EnterpriseConfigurationController,RuntimeConfigurationController,WholesaleExecutionController,WholesaleController,BusinessIntelligenceController,PosFinancialCorrectionController,PosClearanceController,ClearanceCampaignController,RetailFinanceCaseworkController,FinanceCommandCenterController,FinanceCaseworkController,FinanceOperationsController,FinanceVerificationController,FinanceReconciliationController,FinanceAuditReadController,FinanceGuardrailsController,FinanceAuditController,FinanceControlsV2Controller,FinanceExtensionController,RetailFinanceController,FinanceManagementController,DrawerMovementController,SettlementController,CashReconciliationController,PaymentReportsController,PaymentExceptionsController,CheckoutFoundationController,CustomerFinanceController,RetailOpsController,HealthController,PosReviewController,AuthController,StaffController,StaffManagementController,ReplenishmentController,CatalogController,InventoryController,TransfersController,PosController,HqController,AgingInventoryController,StockoutIntelligenceController,AvailabilityAdjustedDemandController,OperationsController,PurchasingController,StockCountsController,RetailController,GovernanceController,StoreController,OrdersController],providers:[Db,EcomOrders,EcomCatalog,EcomFoundationService,EcomSessionGuard,EcomLoginThrottle,EcomSecurityService,AuthService,JwtStrategy,RolesGuard,InventoryService,TransfersService,PosService,OnlineService]})
export class AppModule {}
