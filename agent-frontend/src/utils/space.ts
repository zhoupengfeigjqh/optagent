
import type { WorkspaceDir, WorkspaceSpace } from '../api/types'

/** 空间根目录项（`dir === 空间名`）；只有临时空间有，用于区分扁平空间与数据准备。 */
export function spaceRootDir(space: WorkspaceSpace): WorkspaceDir | null {
  return space.dirs.find((dir) => dir.dir === space.name) ?? null
}

/**
 * 是否扁平空间（2026-11-18 / 025 后仅临时空间）：含空间根目录项即算扁平，展开后根目录文件直接展示；
 * 仍可附带二级目录项（如 `临时空间/后台产出`）。
 */
export function isFlatSpace(space: WorkspaceSpace): boolean {
  return spaceRootDir(space) !== null
}

/** 非根目录的二级目录清单（数据准备的二级目录 / 临时空间的后台产出等）。 */
export function spaceSubDirs(space: WorkspaceSpace): WorkspaceDir[] {
  return space.dirs.filter((dir) => dir.dir !== space.name)
}

export function spaceFileCount(space: WorkspaceSpace): number {
  return space.dirs.reduce((total, dir) => total + dir.files.length, 0)
}
