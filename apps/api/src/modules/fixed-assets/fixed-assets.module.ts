import { Module } from '@nestjs/common';
import { ASSET_REGISTER, AssetRegisterService } from './application/asset-register.service';
import { PrismaAssetRegister } from './infrastructure/prisma-asset-register.repository';
import { AssetRegisterController } from './presentation/asset-register.controller';

@Module({
  controllers: [AssetRegisterController],
  providers: [AssetRegisterService, { provide: ASSET_REGISTER, useClass: PrismaAssetRegister }],
})
export class FixedAssetsModule {}
