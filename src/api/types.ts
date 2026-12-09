import { FastifyInstance } from 'fastify';
import { GraphEngine } from '../core/GraphEngine';
import { TransactionManager } from '../core/TransactionManager';
import type { AuthStore } from '../core/AuthStore';
import type { GeocodingService } from '../core/GeocodingService';
import type { JobManager } from '../core/JobManager';
import type { EditCoordinator } from '../core/EditCoordinator';

export interface AppServices {
    graphEngine: GraphEngine;
    txManager: TransactionManager;
    /** The live auth.yaml, or null when auth is off. */
    authStore: AuthStore | null;
    dataDir: string;
    geocodingService: GeocodingService;
    jobManager: JobManager;
    /** Per-file write locks and last writers for optimistic concurrency (§5.5). */
    editCoordinator: EditCoordinator;
}

export type AppInstance = FastifyInstance & {
    appServices: AppServices;
};
