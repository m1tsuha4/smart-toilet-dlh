import { BadRequestException } from '@nestjs/common';

export function parsePeriod(startDate?: string, endDate?: string) {
  const gte = parseDate(startDate, 'startDate');
  const lte = parseDate(endDate, 'endDate');
  lte.setHours(23, 59, 59, 999);
  if (gte > lte) {
    throw new BadRequestException('startDate must be before endDate');
  }
  return { gte, lte };
}

function parseDate(value: string | undefined, field: string): Date {
  if (!value) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
  }
  const date = new Date(`${value}T00:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || isNaN(date.getTime())) {
    throw new BadRequestException(`Invalid ${field}. Use format YYYY-MM-DD`);
  }
  return date;
}
