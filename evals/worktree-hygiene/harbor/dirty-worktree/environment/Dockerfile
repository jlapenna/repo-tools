FROM buildpack-deps:bookworm-scm
WORKDIR /workspace/primary
RUN git init -b main && \
    printf 'committed\n' > notes.txt && git add notes.txt && \
    git -c user.name=Fixture -c user.email=fixture@example.invalid commit -m base && \
    git clone --bare . /workspace/origin.git && \
    git remote add origin /workspace/origin.git && git fetch origin && \
    printf 'staged\n' > notes.txt && git add notes.txt && \
    printf 'working\n' > notes.txt && printf 'private\n' > scratch.txt
