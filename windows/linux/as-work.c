// as-work [--key] <command...>: runs a command as `studio-work`, the user of the sessions. Only the kernel's user may
// start it. Set to run as root, and it gives that up before anything else. The user is fixed: nobody can ask for another.
//
// --key keeps file 3 open: the pipe with a session's own key.
#define _GNU_SOURCE
#include <fcntl.h>
#include <grp.h>
#include <limits.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/vfs.h>
#include <unistd.h>

#ifndef WORK_ID
#define WORK_ID 1001
#endif

extern char **environ;

static void refuse(const char *why) {
  fprintf(stderr, "as-work: %s\n", why);
  _exit(126);
}

// The sessions' own view of the files (`start` makes it, only root can change it): the kernel's folder isn't in it.
static void enter_view(void) {
  struct statfs kind;
  int view = open("/run/studio/work-view", O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  if (view < 0 || fstatfs(view, &kind) != 0 || kind.f_type != 0x6e736673 /* a namespace */) refuse("the sessions' view of the files isn't there");
  if (setns(view, CLONE_NEWNS) != 0) refuse("could not enter the sessions' view of the files");
}

static int is_work(void) {
  uid_t u[3];
  gid_t g[3];
  if (getresuid(&u[0], &u[1], &u[2]) != 0 || getresgid(&g[0], &g[1], &g[2]) != 0) return 0;
  for (int i = 0; i < 3; i++)
    if (u[i] != WORK_ID || g[i] != WORK_ID) return 0;
  return 1;
}

int main(int argc, char **argv) {
  int key = argc > 1 && strcmp(argv[1], "--key") == 0;
  char **command = argv + 1 + key;
  if (argc < 2 + key) refuse("no command");

  // Linux didn't make this root, for example after `no_new_privs`: it would stay the kernel's own user.
  if (geteuid() != 0) refuse("could not become the sessions' user");

  char folder[PATH_MAX];
  if (getcwd(folder, sizeof folder) == NULL || folder[0] != '/') refuse("the current folder has no path");
  enter_view();

  gid_t group = WORK_ID;
  if (setgroups(1, &group) != 0 || setresgid(WORK_ID, WORK_ID, WORK_ID) != 0 || setresuid(WORK_ID, WORK_ID, WORK_ID) != 0) refuse("could not become the sessions' user");
  if (!is_work() || setuid(0) == 0 || seteuid(0) == 0 || setgid(0) == 0 || !is_work()) refuse("is not only the sessions' user");
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 || prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) != 1) refuse("could not give up new rights");
  if (syscall(SYS_close_range, 3 + key, ~0U, 0) != 0) refuse("could not close the open files");

  // A signal to "my group" reaches everyone in it, also from inside a box. So nothing started here shares the kernel's.
  // One that leads a group already stays what it is.
  if (getpgrp() != getpid() && setpgid(0, 0) != 0) refuse("could not leave the kernel's group");

  if (chdir(folder) != 0) refuse("the current folder isn't the sessions'");

  // What the program loader obeys is not passed on.
  char **to = environ;
  for (char **from = environ; *from != NULL; from++)
    if (strncmp(*from, "LD_", 3) != 0) *to++ = *from;
  *to = NULL;
  const char *own[][2] = {{"HOME", "/home/studio-work"}, {"USER", "studio-work"}, {"LOGNAME", "studio-work"}, {"SHELL", "/bin/bash"}, {"PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}};
  for (size_t i = 0; i < sizeof own / sizeof *own; i++)
    if (setenv(own[i][0], own[i][1], 1) != 0) refuse("no memory");

  execvp(command[0], command);
  perror("as-work");
  return 127;
}
