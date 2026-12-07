#define _DARWIN_C_SOURCE
#include <node_api.h>

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <unistd.h>

// No operation resolves an input pathname or follows an untrusted symlink.
static int observed(int parent, const char *leaf) {
  struct stat before, after;
  if (fstatat(parent, leaf, &before, AT_SYMLINK_NOFOLLOW) < 0)
    return -errno;
  const bool directory = S_ISDIR(before.st_mode);
  if (!directory && !S_ISREG(before.st_mode))
    return -ELOOP;

  // Nonblocking open also covers a FIFO substituted after fstatat. Privileged
  // mounts and processes running as the operator are outside this boundary.
  const int fd = openat(parent, leaf,
                        O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK |
                            O_NOCTTY | (directory ? O_DIRECTORY : 0));
  if (fd < 0)
    return -errno;
  const int status = fstat(fd, &after);
  const int fault = status < 0 ? errno : ESTALE;
  if (status == 0 && before.st_dev == after.st_dev &&
      before.st_ino == after.st_ino &&
      (before.st_mode & S_IFMT) == (after.st_mode & S_IFMT))
    return fd;
  close(fd);
  return -fault;
}

static int local_apfs(int fd) {
  struct statfs info;
  if (fstatfs(fd, &info) < 0)
    return -errno;
  return (info.f_flags & MNT_LOCAL) != 0 &&
         (info.f_flags & MNT_IGNORE_OWNERSHIP) == 0 &&
         strcmp(info.f_fstypename, "apfs") == 0;
}

static int restrict_acl(int fd) {
  acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
  if (acl == NULL)
    return errno == ENOENT ? 1 : -errno;
  acl_entry_t entry;
  int result = 1;
  int cursor = ACL_FIRST_ENTRY;
  if (acl_valid(acl) < 0)
    result = -errno;
  while (result == 1) {
    if (acl_get_entry(acl, cursor, &entry) < 0) {
      // Darwin returns EINVAL at the end of a valid ACL.
      if (errno != EINVAL)
        result = -errno;
      break;
    }
    acl_tag_t tag;
    if (acl_get_tag_type(entry, &tag) < 0)
      result = -errno;
    else if (tag != ACL_EXTENDED_DENY)
      result = 0;
    cursor = ACL_NEXT_ENTRY;
  }
  acl_free(acl);
  return result;
}

static bool basename_arg(napi_env env, napi_value value, char *out) {
  size_t length;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok ||
      length == 0 || length > NAME_MAX)
    return false;
  if (napi_get_value_string_utf8(env, value, out, NAME_MAX + 1, &length) !=
      napi_ok)
    return false;
  return strlen(out) == length && strchr(out, '/') == NULL &&
         strcmp(out, ".") != 0 && strcmp(out, "..") != 0;
}

enum op {
  directory,
  inspect,
  create,
  make,
  remove_file,
  remove_dir,
  exists,
  link_file,
  apfs,
  acl
};

static napi_value call(napi_env env, napi_callback_info info) {
  napi_value args[4], value;
  size_t count = 4;
  void *data;
  int32_t dir, dest;
  int result;
  char leaf[NAME_MAX + 1], target[NAME_MAX + 1];
  if (napi_get_cb_info(env, info, &count, args, NULL, &data) != napi_ok ||
      count < 1 || napi_get_value_int32(env, args[0], &dir) != napi_ok ||
      dir < 0)
    goto invalid;
  const enum op op = (enum op)(intptr_t)data;
  if (op == apfs)
    result = local_apfs(dir);
  else if (op == acl)
    result = restrict_acl(dir);
  else {
    if (count < 2 || !basename_arg(env, args[1], leaf))
      goto invalid;
    switch (op) {
    case directory:
      result =
          openat(dir, leaf, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      if (result < 0)
        result = -errno;
      break;
    case inspect:
      result = observed(dir, leaf);
      break;
    case create:
      result =
          openat(dir, leaf,
                 O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
      if (result < 0)
        result = -errno;
      break;
    case make:
      result = mkdirat(dir, leaf, 0700) < 0 ? -errno : 0;
      break;
    case remove_file:
      result = unlinkat(dir, leaf, 0) < 0 ? -errno : 0;
      break;
    case remove_dir:
      result = unlinkat(dir, leaf, AT_REMOVEDIR) < 0 ? -errno : 0;
      break;
    case exists: {
      struct stat info;
      result = fstatat(dir, leaf, &info, AT_SYMLINK_NOFOLLOW) == 0
                   ? 1
                   : (errno == ENOENT ? 0 : -errno);
      break;
    }
    case link_file:
      if (count != 4 || napi_get_value_int32(env, args[2], &dest) != napi_ok ||
          dest < 0 || !basename_arg(env, args[3], target))
        goto invalid;
      result = linkat(dir, leaf, dest, target, 0) < 0 ? -errno : 0;
      break;
    default:
      goto invalid;
    }
  }
  if (napi_create_int32(env, result, &value) == napi_ok)
    return value;
  // A descriptor has not crossed into JavaScript if the return value failed.
  if ((op == directory || op == inspect || op == create) && result >= 0)
    close(result);
  return NULL;
invalid:
  napi_throw_type_error(env, NULL, "Invalid local filesystem operation");
  return NULL;
}

NAPI_MODULE_INIT() {
  static const struct {
    const char *name;
    enum op op;
  } bindings[] = {
      {"directory", directory},    {"inspect", inspect},
      {"create", create},          {"make", make},
      {"removeFile", remove_file}, {"removeDirectory", remove_dir},
      {"exists", exists},          {"link", link_file},
      {"isLocalApfs", apfs},       {"isRestrictedAcl", acl},
  };
  for (size_t i = 0; i < sizeof(bindings) / sizeof(*bindings); ++i) {
    napi_value function;
    if (napi_create_function(env, bindings[i].name, NAPI_AUTO_LENGTH, call,
                             (void *)(intptr_t)bindings[i].op,
                             &function) != napi_ok ||
        napi_set_named_property(env, exports, bindings[i].name, function) !=
            napi_ok)
      return NULL;
  }
  return exports;
}
