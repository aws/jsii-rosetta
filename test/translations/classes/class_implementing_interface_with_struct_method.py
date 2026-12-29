@jsii.implements(IBundler)
class MyBundler:
    def try_bundle(self, output_dir, *, working_directory=None, output_type=None):
        print(working_directory)
        return True
