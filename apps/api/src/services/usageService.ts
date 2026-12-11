/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from '../lib/prisma';

interface LogUsageInput {
  apiKeyId: string;
  groupId: string;
  method: string;
  path: string;
  statusCode: number;
  responseTimeMs: number;
  requestBodySize: number;
  responseBodySize: number;
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Insert a usage log entry (fire-and-forget from middleware)
 */
export async function logUsage(data: LogUsageInput): Promise<void> {
  await prisma.apiKeyUsageLog.create({
    data: {
      apiKeyId: data.apiKeyId,
      groupId: data.groupId,
      method: data.method,
      path: data.path,
      statusCode: data.statusCode,
      responseTimeMs: data.responseTimeMs,
      requestBodySize: data.requestBodySize,
      responseBodySize: data.responseBodySize,
      ipAddress: data.ipAddress,
      userAgent: data.userAgent,
    },
  });
}

interface DateRange {
  from: Date;
  to: Date;
}

/**
 * The owner of an API key in this tenant, or null when no key with that id belongs to the tenant.
 */
export async function keyOwnerInGroup(apiKeyId: string, groupId: string): Promise<string | null> {
  const key = await prisma.apiKey.findFirst({ where: { id: apiKeyId, groupId }, select: { userId: true } });
  return key?.userId ?? null;
}

/**
 * Get aggregated usage stats for a specific API key
 */
export async function getUsageStats(apiKeyId: string, range: DateRange) {
  const [logs, daily] = await Promise.all([
    prisma.apiKeyUsageLog.aggregate({
      where: {
        apiKeyId,
        createdAt: { gte: range.from, lte: range.to },
      },
      _count: true,
      _avg: { responseTimeMs: true },
    }),
    prisma.apiKeyUsageDaily.findMany({
      where: {
        apiKeyId,
        date: { gte: range.from, lte: range.to },
      },
      orderBy: { date: 'asc' },
    }),
  ]);

  const successCount = await prisma.apiKeyUsageLog.count({
    where: {
      apiKeyId,
      createdAt: { gte: range.from, lte: range.to },
      statusCode: { lt: 400 },
    },
  });

  const totalRequests = logs._count;

  return {
    totalRequests,
    successCount,
    errorCount: totalRequests - successCount,
    successRate: totalRequests > 0 ? (successCount / totalRequests) * 100 : 0,
    avgResponseTimeMs: Math.round(logs._avg.responseTimeMs || 0),
    daily: daily.map((d: any) => ({
      date: d.date.toISOString().split('T')[0],
      totalRequests: d.totalRequests,
      successCount: d.successCount,
      errorCount: d.errorCount,
      avgResponseTimeMs: d.avgResponseTimeMs,
    })),
  };
}

/**
 * Get usage stats for all keys in a group
 */
export async function getGroupUsageStats(groupId: string, range: DateRange) {
  const [totals, perKey] = await Promise.all([
    prisma.apiKeyUsageLog.aggregate({
      where: {
        groupId,
        createdAt: { gte: range.from, lte: range.to },
      },
      _count: true,
      _avg: { responseTimeMs: true },
    }),
    prisma.apiKeyUsageLog.groupBy({
      by: ['apiKeyId'],
      where: {
        groupId,
        createdAt: { gte: range.from, lte: range.to },
      },
      _count: true,
      _avg: { responseTimeMs: true },
    }),
  ]);

  const successCount = await prisma.apiKeyUsageLog.count({
    where: {
      groupId,
      createdAt: { gte: range.from, lte: range.to },
      statusCode: { lt: 400 },
    },
  });

  // Get daily totals for the group
  const daily = await prisma.apiKeyUsageDaily.groupBy({
    by: ['date'],
    where: {
      groupId,
      date: { gte: range.from, lte: range.to },
    },
    _sum: {
      totalRequests: true,
      successCount: true,
      errorCount: true,
    },
    orderBy: { date: 'asc' },
  });

  // Get key names for the per-key breakdown
  const keyIds = perKey.map((k) => k.apiKeyId);
  const keys = keyIds.length > 0
    ? await prisma.apiKey.findMany({
        where: { id: { in: keyIds } },
        select: { id: true, name: true, keyPrefix: true, agentType: true },
      })
    : [];

  const keyMap = new Map(keys.map((k: any) => [k.id, k]));
  const totalRequests = totals._count;

  return {
    totalRequests,
    successCount,
    errorCount: totalRequests - successCount,
    successRate: totalRequests > 0 ? (successCount / totalRequests) * 100 : 0,
    avgResponseTimeMs: Math.round(totals._avg.responseTimeMs || 0),
    perKey: perKey.map((k: any) => {
      const key = keyMap.get(k.apiKeyId);
      return {
        apiKeyId: k.apiKeyId,
        name: key?.name || 'Unknown',
        keyPrefix: key?.keyPrefix || '',
        agentType: key?.agentType || 'NONE',
        totalRequests: k._count,
        avgResponseTimeMs: Math.round(k._avg.responseTimeMs || 0),
      };
    }),
    daily: daily.map((d: any) => ({
      date: d.date.toISOString().split('T')[0],
      totalRequests: d._sum.totalRequests || 0,
      successCount: d._sum.successCount || 0,
      errorCount: d._sum.errorCount || 0,
    })),
  };
}

/**
 * Aggregate usage logs into daily summaries: the logs of YESTERDAY, and of no other day.
 * Called by the nightly job and once shortly after each start. A day is therefore aggregated only when the API
 * runs on the day after it. A day followed by a day on which Neleus did not run is never aggregated; its raw
 * log rows stay until the retention period removes them.
 */
export async function aggregateDaily(): Promise<number> {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);

  const endOfYesterday = new Date(yesterday);
  endOfYesterday.setHours(23, 59, 59, 999);

  // Group logs by apiKeyId for yesterday
  const grouped = await prisma.apiKeyUsageLog.groupBy({
    by: ['apiKeyId', 'groupId'],
    where: {
      createdAt: { gte: yesterday, lte: endOfYesterday },
    },
    _count: true,
    _avg: { responseTimeMs: true },
    _sum: { requestBodySize: true, responseBodySize: true },
  });

  let upsertCount = 0;

  for (const group of grouped) {
    const successCount = await prisma.apiKeyUsageLog.count({
      where: {
        apiKeyId: group.apiKeyId,
        createdAt: { gte: yesterday, lte: endOfYesterday },
        statusCode: { lt: 400 },
      },
    });

    await prisma.apiKeyUsageDaily.upsert({
      where: {
        apiKeyId_date: {
          apiKeyId: group.apiKeyId,
          date: yesterday,
        },
      },
      create: {
        apiKeyId: group.apiKeyId,
        groupId: group.groupId,
        date: yesterday,
        totalRequests: group._count,
        successCount,
        errorCount: group._count - successCount,
        avgResponseTimeMs: Math.round(group._avg.responseTimeMs || 0),
        totalRequestBytes: BigInt(group._sum.requestBodySize || 0),
        totalResponseBytes: BigInt(group._sum.responseBodySize || 0),
      },
      update: {
        totalRequests: group._count,
        successCount,
        errorCount: group._count - successCount,
        avgResponseTimeMs: Math.round(group._avg.responseTimeMs || 0),
        totalRequestBytes: BigInt(group._sum.requestBodySize || 0),
        totalResponseBytes: BigInt(group._sum.responseBodySize || 0),
      },
    });

    upsertCount++;
  }

  return upsertCount;
}

/**
 * Prune old usage logs (older than 30 days)
 */
export async function pruneOldLogs(): Promise<number> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);

  const result = await prisma.apiKeyUsageLog.deleteMany({
    where: {
      createdAt: { lt: cutoff },
    },
  });

  return result.count;
}
