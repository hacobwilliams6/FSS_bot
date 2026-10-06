function hasAny(member, roleIds) {
  return roleIds.some((id) => member.roles.cache.has(id));
}

function checkRole(
  actor,
  target,
  role,
  bot,
  managerRole,
  directorRoleIds,
  ownerId
) {
  if (!managerRole) {
    throw new Error(
      "The Manager group role was not found. Check config.json."
    );
  }

  if (actor.id === target.id) {
    throw new Error("You cannot change your own roles.");
  }

  if (target.id === ownerId || target.user.bot) {
    throw new Error(
      "You cannot change the server owner's roles or a bot's roles."
    );
  }

  if (role.managed || role.id === role.guild.id) {
    throw new Error("That role cannot be assigned.");
  }

  if (
    role.comparePositionTo(managerRole) > 0 &&
    !hasAny(actor, directorRoleIds)
  ) {
    throw new Error(
      "Only Directors can assign ranks above the Manager group role."
    );
  }

  if (
    actor.id !== ownerId &&
    (
      role.comparePositionTo(actor.roles.highest) >= 0 ||
      target.roles.highest.comparePositionTo(actor.roles.highest) >= 0
    )
  ) {
    throw new Error(
      "The member and assigned role must both be below your highest role."
    );
  }

  if (
    !target.manageable ||
    role.comparePositionTo(bot.roles.highest) >= 0
  ) {
    throw new Error(
      "Move the bot's role above the member and the role you want to assign."
    );
  }
}

module.exports = { hasAny, checkRole };