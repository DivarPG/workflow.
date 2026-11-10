import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';

const maxPostgresInt = 2_147_483_647;

export class UpdateTimerSettingsDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(maxPostgresInt)
  workMinutes?: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(maxPostgresInt)
  shortBreakMinutes?: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(maxPostgresInt)
  longBreakMinutes?: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(maxPostgresInt)
  longBreakEvery?: number;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  autoStartBreaks?: boolean;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  autoStartWork?: boolean;
}
