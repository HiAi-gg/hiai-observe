import { Elysia, t } from "elysia";
import { logger } from "../lib/logger.js";
import { applyScope, assertResourceProject, isScope } from "../lib/project-scope.js";
import {
  deleteSourceMaps,
  listSourceMaps,
  readSourceMap,
  SourceMapError,
  saveSourceMap,
} from "../lib/sourcemaps.js";

const MAX_SOURCEMAP_BYTES = 10 * 1024 * 1024;

export const sourcemapsRoutes = new Elysia({ prefix: "/api/sourcemaps" })

  // Upload source map for a release
  .post(
    "/:projectId",
    async ({ params, body, request, set }) => {
      try {
        const scope = await applyScope({
          request,
          query: { projectId: params.projectId },
          set,
        });
        if (!isScope(scope)) return scope;
        if (!scope.admin && scope.projectId !== params.projectId) {
          set.status = 403;
          return { error: "Forbidden: project mismatch" };
        }

        const { file, release } = body;
        if (file.size > MAX_SOURCEMAP_BYTES) {
          set.status = 413;
          return { error: "Payload too large", detail: "Max size: 10MB" };
        }
        const content = Buffer.from(await file.arrayBuffer());
        const name = await saveSourceMap(
          params.projectId,
          release,
          body.name ?? (file.name || "bundle.js.map"),
          content,
        );
        return {
          uploaded: true,
          projectId: params.projectId,
          release,
          name,
          size: content.length,
        };
      } catch (err) {
        if (err instanceof SourceMapError) {
          set.status = 400;
          return { error: err.message };
        }
        logger.error("Source map upload failed", { error: String(err) });
        set.status = 500;
        return { error: "Upload failed" };
      }
    },
    {
      params: t.Object({ projectId: t.String({ format: "uuid" }) }),
      body: t.Object({
        file: t.File(),
        release: t.String({ minLength: 1, maxLength: 200 }),
        /** Path of the bundled file, such as assets/app.js. Default: the uploaded file's name. */
        name: t.Optional(t.String({ minLength: 1, maxLength: 500 })),
      }),
    },
  )

  // Download source map for a release
  .get(
    "/:projectId/:release",
    async ({ params, query, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;
      if (!assertResourceProject(params.projectId, scope.projectId, scope.admin)) {
        set.status = 403;
        return { error: "Forbidden: project mismatch" };
      }

      let content: string | null;
      try {
        content = await readSourceMap(params.projectId, params.release, query.name);
      } catch (err) {
        if (!(err instanceof SourceMapError)) throw err;
        set.status = 400;
        return { error: err.message };
      }
      if (content === null) {
        set.status = 404;
        return { error: "Source map not found" };
      }
      return new Response(content, {
        headers: { "Content-Type": "application/json" },
      });
    },
    {
      params: t.Object({
        projectId: t.String({ format: "uuid" }),
        release: t.String(),
      }),
      query: t.Object({ name: t.Optional(t.String()) }),
    },
  )

  // List uploaded source maps for a project
  .get(
    "/:projectId",
    async ({ params, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;
      if (!assertResourceProject(params.projectId, scope.projectId, scope.admin)) {
        set.status = 403;
        return { error: "Forbidden: project mismatch" };
      }

      const files = await listSourceMaps(params.projectId);
      return { releases: [...new Set(files.map((file) => file.release))], files };
    },
    {
      params: t.Object({ projectId: t.String({ format: "uuid" }) }),
    },
  )

  // Delete the source maps of a release
  .delete(
    "/:projectId/:release",
    async ({ params, request, set }) => {
      const scope = await applyScope({
        request,
        set,
      });
      if (!isScope(scope)) return scope;
      if (!assertResourceProject(params.projectId, scope.projectId, scope.admin)) {
        set.status = 403;
        return { error: "Forbidden: project mismatch" };
      }

      const deleted = await deleteSourceMaps(params.projectId, params.release);
      if (!deleted) {
        set.status = 404;
        return { error: "Source map not found" };
      }
      return { deleted: true };
    },
    {
      params: t.Object({
        projectId: t.String({ format: "uuid" }),
        release: t.String(),
      }),
    },
  );
