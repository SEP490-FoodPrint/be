import { HttpError } from "../../utils/http-error";
import type { AuthPrincipal } from "../../types/auth";
import {
  sampleStorageRepository,
  type SampleStorageRepository,
} from "./sample-storage.repository";
import type {
  SampleStorageQueryInput,
  SampleStorageWriteInput,
} from "./sample-storage.validation";

export class SampleStorageService {
  constructor(
    private readonly repository: SampleStorageRepository = sampleStorageRepository,
  ) {}

  private resolveSchoolId(
    principal: AuthPrincipal,
    targetSchoolId?: string,
  ): string {
    if (principal.orgType === "SYSTEM") {
      if (targetSchoolId) return targetSchoolId;
      throw new HttpError(400, "Vui lòng chọn trường.");
    }
    if (principal.orgType === "SCHOOL" && principal.schoolId) {
      return principal.schoolId;
    }
    throw new HttpError(403, "Chỉ tài khoản trường được xem tủ mẫu.");
  }

  async list(principal: AuthPrincipal, query: SampleStorageQueryInput) {
    const schoolId = this.resolveSchoolId(principal, query.schoolId);
    const rawUnits = await this.repository.list(
      schoolId,
      query.search,
      query.status,
    );

    let totalCapacity = 0;
    let totalStoredSamples = 0;
    let activeUnits = 0;
    let maintenanceUnits = 0;
    let inactiveUnits = 0;

    const items = rawUnits.map((u) => {
      const activeSamples = u._count.retainedSamples;
      const effectiveUsage = Math.max(u.currentUsage, activeSamples);
      const occupancyRate =
        u.capacity > 0
          ? Math.min(100, Math.round((effectiveUsage / u.capacity) * 100))
          : 0;

      totalCapacity += u.capacity;
      totalStoredSamples += effectiveUsage;

      if (u.status === "ACTIVE") activeUnits++;
      else if (u.status === "MAINTENANCE") maintenanceUnits++;
      else if (u.status === "INACTIVE") inactiveUnits++;

      return {
        id: u.id,
        schoolId: u.schoolId,
        code: u.code,
        name: u.name,
        location: u.location,
        temperatureRange: u.temperatureRange,
        currentTemperature: u.currentTemperature
          ? Number(u.currentTemperature)
          : null,
        capacity: u.capacity,
        currentUsage: effectiveUsage,
        storedSamples: activeSamples,
        occupancyRate,
        compartmentCount: u.compartmentCount,
        status: u.status,
        description: u.description || null,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
      };
    });

    return {
      stats: {
        totalUnits: items.length,
        activeUnits,
        maintenanceUnits,
        inactiveUnits,
        totalCapacity,
        totalStoredSamples,
      },
      items,
    };
  }

  async getById(principal: AuthPrincipal, id: string) {
    const schoolId = this.resolveSchoolId(principal);
    const unit = await this.repository.findById(id, schoolId);
    if (!unit) {
      throw new HttpError(404, "Không tìm thấy tủ lưu mẫu yêu cầu");
    }

    const activeSamples = unit.retainedSamples.length;
    const effectiveUsage = Math.max(unit.currentUsage, activeSamples);
    const occupancyRate =
      unit.capacity > 0
        ? Math.min(100, Math.round((effectiveUsage / unit.capacity) * 100))
        : 0;

    return {
      id: unit.id,
      schoolId: unit.schoolId,
      code: unit.code,
      name: unit.name,
      location: unit.location,
      temperatureRange: unit.temperatureRange,
      currentTemperature: unit.currentTemperature
        ? Number(unit.currentTemperature)
        : null,
      capacity: unit.capacity,
      currentUsage: effectiveUsage,
      storedSamples: activeSamples,
      occupancyRate,
      compartmentCount: unit.compartmentCount,
      status: unit.status,
      description: unit.description || null,
      retainedSamples: unit.retainedSamples.map((s) => ({
        id: s.id,
        dishId: s.dishId,
        batchCode: s.CookingBatch?.batchCode || null,
        sampledAt: s.sampledAt,
        quantity: s.quantity ? Number(s.quantity) : null,
        unit: s.unit || null,
        storageLocation: s.storageLocation || null,
        status: s.status,
      })),
      createdAt: unit.createdAt,
      updatedAt: unit.updatedAt,
    };
  }

  async create(principal: AuthPrincipal, input: SampleStorageWriteInput) {
    const schoolId = this.resolveSchoolId(principal);

    const sameName = await this.repository.findByName(schoolId, input.name);
    if (sameName)
      throw new HttpError(409, `Tên tủ "${input.name}" đã được dùng.`);

    const code = input.code;
    // Không nhập mã: hệ thống cấp mã thống nhất FP-SU-xxxxx (đánh số toàn hệ thống).
    if (!code) return this.repository.createWithGeneratedCode(schoolId, input);
    const existing = await this.repository.findByCode(schoolId, code);
    if (existing) {
      throw new HttpError(409, `Mã tủ ${code} đã được dùng.`);
    }

    return this.repository.create(schoolId, { ...input, code });
  }

  async update(
    principal: AuthPrincipal,
    id: string,
    input: SampleStorageWriteInput,
  ) {
    const schoolId = this.resolveSchoolId(principal);

    const current = await this.repository.findById(id, schoolId);
    if (!current) {
      throw new HttpError(404, "Không tìm thấy tủ lưu mẫu cần cập nhật");
    }

    // Chỉ sửa tủ khi mọi mẫu trong tủ đã hủy (đủ 24 giờ).
    const storedSamples = await this.repository.countActiveStoredSamples(id);
    if (storedSamples > 0) {
      throw new HttpError(
        409,
        `Tủ còn ${storedSamples} mẫu chưa hủy. Hủy hết mẫu rồi mới sửa tủ.`,
      );
    }

    if (input.name.trim().toLowerCase() !== current.name.trim().toLowerCase()) {
      const sameName = await this.repository.findByName(schoolId, input.name);
      if (sameName && sameName.id !== id)
        throw new HttpError(409, `Tên tủ "${input.name}" đã được dùng.`);
    }

    const code = input.code || current.code;
    if (code !== current.code) {
      const duplicate = await this.repository.findByCode(schoolId, code);
      if (duplicate && duplicate.id !== id) {
        throw new HttpError(409, `Mã tủ ${code} đã được dùng.`);
      }
    }

    return this.repository.update(id, { ...input, code });
  }

  async delete(principal: AuthPrincipal, id: string) {
    const schoolId = this.resolveSchoolId(principal);

    const current = await this.repository.findById(id, schoolId);
    if (!current) {
      throw new HttpError(404, "Không tìm thấy tủ lưu mẫu cần xóa");
    }

    const activeStoredSamples =
      await this.repository.countActiveStoredSamples(id);
    if (activeStoredSamples > 0) {
      throw new HttpError(
        400,
        `Tủ còn ${activeStoredSamples} mẫu. Hãy chuyển hoặc hủy mẫu trước.`,
      );
    }

    await this.repository.delete(id);
    return {
      id,
      code: current.code,
      message: `Đã xóa tủ lưu mẫu '${current.name}' (${current.code}) thành công`,
    };
  }
}

export const sampleStorageService = new SampleStorageService();
